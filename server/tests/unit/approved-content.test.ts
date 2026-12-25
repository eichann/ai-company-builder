/**
 * 承認した中身 (`src/services/approved-content.ts`, design 「成果物の版と承認」 2026-12-18): only the gate makes approved
 * content and what the senders take; a copy or a forged value opens nothing; a mail is built from the approved version
 * alone and its files' bytes must be the approved ones; right before it leaves, a newer version or an erased text means
 * it is no longer approved. Over the real fixed-content service (an in-memory repository behind it).
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { memoryFixedPayloads } from '../helpers/approved'
import {
  approvedText, approveShown, chatReplyToSend, mailToSend, openChatReplyToSend, openMailToSend, stillApproved,
  type ApprovedContent, type MailToSend,
} from '../../src/services/approved-content'

const world = () => ({ fixed: memoryFixedPayloads() })

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const PDF = new TextEncoder().encode('%PDF-1.7\n見積書')
const MAIL = { from: 'sato@div.example', to: ['suzuki@a-corp.example'], cc: [], subject: 'お見積り', body: '見積書を添えます。', attachments: [{ name: '見積書.pdf', size: PDF.byteLength, sha256: sha(PDF) }] }
const build = (approved: ApprovedContent, bytes: Uint8Array = PDF) =>
  mailToSend(approved, { date: new Date(0), messageId: () => '<acb.1@div.example>', fileBytes: () => bytes })

describe('承認した中身', () => {
  it('承認した中身は関所だけが作る：見せたハッシュが最新の版のものでなければ作れない（古い版・本文が消えた版・形の違う指紋）', () => {
    const { fixed } = world()
    const v1 = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const v2 = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify({ ...MAIL, body: '直した本文' }))!
    expect(approveShown(fixed, 'c1', 'outbound_message', 'm1', v1.hash)).toEqual({ ok: false, reason: 'changed' })
    expect(approveShown(fixed, 'c1', 'outbound_message', 'm1', 'sha256:xyz')).toEqual({ ok: false, reason: 'bad-hash' })
    const r = approveShown(fixed, 'c1', 'outbound_message', 'm1', v2.hash)
    expect(r.ok && { version: r.approved.version, hash: r.approved.hash }).toEqual({ version: 2, hash: v2.hash })
    fixed.clearBodies('c1', 'outbound_message', ['m1'])
    expect(approveShown(fixed, 'c1', 'outbound_message', 'm1', v2.hash)).toEqual({ ok: false, reason: 'body-deleted' })
  })

  it('コピーや作り物の「承認した中身」では何も開けず、何も送れない', () => {
    const { fixed } = world()
    const v = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const r = approveShown(fixed, 'c1', 'outbound_message', 'm1', v.hash)
    if (!r.ok) throw new Error('approved')
    expect(approvedText(r.approved, 'c1')).toBe(JSON.stringify(MAIL))
    // Another company's name on the same proof opens nothing.
    expect(() => approvedText(r.approved, 'c2')).toThrow()
    const copy = { ...r.approved } as ApprovedContent
    expect(() => approvedText(copy, 'c1')).toThrow()
    expect(stillApproved(fixed, copy)).toBe(false)
    expect(() => build(copy)).toThrow()
    const forgedMail = { version: 1 } as unknown as MailToSend
    expect(() => openMailToSend(forgedMail, 'c1')).toThrow()
    const built = build(r.approved)
    if (!built.ok) throw new Error('built')
    expect(() => openMailToSend({ ...built.mail } as MailToSend, 'c1')).toThrow()
    // Approved in one company, it goes out through no other company's account.
    expect(() => openMailToSend(built.mail, 'c2')).toThrow()
    // What the adapter gets cannot be changed on the way (another message, another thread, another way).
    const opened = openMailToSend(built.mail, 'c1')
    expect(Object.isFrozen(opened)).toBe(true)
    expect(() => { (opened as { raw: string }).raw = 'other' }).toThrow()
    // A stand-in for the stored versions (answering whatever it likes) approves nothing.
    const standIn = { matches: () => ({ ok: true, row: { version: 1, hash: v.hash, canonical: '{}' } }), current: () => null } as never
    expect(() => approveShown(standIn, 'c1', 'outbound_message', 'm1', v.hash)).toThrow()
  })

  it('送るメールは承認した版の中身だけから組み立て、添えるファイルのバイトが承認と違えば作らない', () => {
    const { fixed } = world()
    const v = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const r = approveShown(fixed, 'c1', 'outbound_message', 'm1', v.hash)
    if (!r.ok) throw new Error('approved')
    expect(build(r.approved, new TextEncoder().encode('%PDF-1.7\n請求書'))).toEqual({ ok: false, reason: 'file-changed' })
    const built = build(r.approved)
    if (!built.ok) throw new Error('built')
    const opened = openMailToSend(built.mail, 'c1')
    expect(opened.upload).toBe(true)
    const message = Buffer.from(opened.raw, 'base64url').toString('utf8')
    expect(message).toContain('To: suzuki@a-corp.example')
    expect(message).toContain(Buffer.from('見積書を添えます。', 'utf8').toString('base64'))
    expect(message).toContain(Buffer.from(PDF).toString('base64'))
    // A chat reply is not a mail: the gate makes no mail of it, and a mail's content is no reply.
    const chat = fixed.fix('c1', 'outbound_message', 'm2', JSON.stringify({ from: 'sato@div.example', thread: { channel: 'C1', ts: '1.000100' }, body: '承知しました' }))!
    const rc = approveShown(fixed, 'c1', 'outbound_message', 'm2', chat.hash)
    if (!rc.ok) throw new Error('approved')
    expect(build(rc.approved)).toEqual({ ok: false, reason: 'not-a-mail' })
    expect(chatReplyToSend(r.approved)).toEqual({ ok: false, reason: 'not-a-reply' })
    const reply = chatReplyToSend(rc.approved)
    if (!reply.ok) throw new Error('reply')
    const openedReply = openChatReplyToSend(reply.reply, 'c1', 'u-sato')
    expect(openedReply).toEqual({ companyId: 'c1', ref: { channelId: 'C1', threadTs: '1.000100' }, text: '承知しました' })
    expect(Object.isFrozen(openedReply.ref)).toBe(true)
    expect(() => openChatReplyToSend(reply.reply, 'c2', 'u-sato')).toThrow()
    // A first message names one person instead of a thread; without one it is nothing the chat can post.
    const start = fixed.fix('c1', 'outbound_message', 'm3', JSON.stringify({ kind: 'chat_start', from: 'sato@div.example', to: { person: 'U1', email: 'tanaka@div.example', name: null }, body: 'お願いします' }))!
    const rs = approveShown(fixed, 'c1', 'outbound_message', 'm3', start.hash)
    if (!rs.ok) throw new Error('approved')
    expect(build(rs.approved)).toEqual({ ok: false, reason: 'not-a-mail' })
    const first = chatReplyToSend(rs.approved)
    if (!first.ok) throw new Error('start')
    expect(openChatReplyToSend(first.reply, 'c1', 'u-sato')).toEqual({ companyId: 'c1', person: 'U1', text: 'お願いします' })
  })

  it('送る直前の再確認：新しい版ができた・本文が消えたら、もう承認したものではない', () => {
    const { fixed } = world()
    const v = fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const r = approveShown(fixed, 'c1', 'outbound_message', 'm1', v.hash)
    if (!r.ok) throw new Error('approved')
    expect(stillApproved(fixed, r.approved)).toBe(true)
    // The same text stored again is a new version (same hash): what was approved is no longer the newest.
    fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))
    expect(stillApproved(fixed, r.approved)).toBe(false)

    const w = world()
    const v2 = w.fixed.fix('c1', 'outbound_message', 'm1', JSON.stringify(MAIL))!
    const r2 = approveShown(w.fixed, 'c1', 'outbound_message', 'm1', v2.hash)
    if (!r2.ok) throw new Error('approved')
    w.fixed.clearBodies('c1', 'outbound_message', ['m1'])
    expect(stillApproved(w.fixed, r2.approved)).toBe(false)
  })
})
