/**
 * Outbound mail for the member's own screens (milestone 4 G8,
 * `.claude/rules/outbound-mail.md`; contract shared/types/outbound-mail.ts).
 * Mounted at /api/companies/:companyId. The member's **session** only: these
 * are the only routes that send, add a typed address, resolve or discard. The
 * member's AI drafts through /api/records-ai/outbound (records-ai.ts), which
 * has none of them.
 *
 *   POST /outbound-recipients               verified recipients of a minutes / deal
 *   POST /outbound                          a new draft
 *   GET  /outbound/:messageId               the author's draft
 *   PUT  /outbound/:messageId               a new version
 *   GET  /outbound/:messageId/recipients    the draft's candidates (typed ones included)
 *   POST /outbound/:messageId/recipients    「あなたが入力」 an address
 *   POST /outbound/:messageId/attachments   a PDF attached (JSON, the bytes as base64) → a new version
 *                                           { ask }: a record's document as it is now, to print and attach
 *   DELETE /outbound/:messageId/attachments/:sha256?expectedVersion=N   a file taken off → a new version
 *   GET  /outbound/:messageId/attachments/:sha256   the file's bytes (the person opens what will be sent)
 *   POST /outbound/:messageId/send          「この内容で送る」 { hash, awaitReply?, attachmentsShown?, resendReason?, leaveUnfilled? }
 *   POST /outbound/:messageId/resolve       { sent } after an unknown send
 *   POST /outbound/:messageId/discard       「捨てる」
 *
 * The recipients of a context are `/outbound-recipients`, not
 * `/outbound/recipients`: a static segment next to `/outbound/:messageId`
 * would make Hono fall back to another router (records.md).
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { selfReportedProvenance } from '../services/record-engine'
import { answer } from './respond'
import { companyMember, serviceBody } from './guards'
import { attachmentAnswer, attachmentBodyLimit, documentAsk } from './mail-attachments'

export const outboundMailRoute = new Hono()
const { outboundMail } = services

/** A person's change, with the provenance their app reports (informational only). */
const humanWith = (body: unknown) => ({ kind: 'human' as const, ...selfReportedProvenance(body) })

outboundMailRoute.post('/outbound-recipients', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  return answer(c, await outboundMail.recipients(m, c.var.body))
})

outboundMailRoute.post('/outbound', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  const body = c.var.body
  const result = await outboundMail.create(m, humanWith(body), body)
  return answer(c, result, result.ok && result.value.reused ? 200 : 201)
})

outboundMailRoute.get('/outbound/:messageId', companyMember, async (c) => {
  const m = c.var.member
  return answer(c, await outboundMail.shown(m, c.req.param('messageId')))
})

outboundMailRoute.put('/outbound/:messageId', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  const body = c.var.body
  return answer(c, await outboundMail.update(m, humanWith(body), c.req.param('messageId'), body))
})

outboundMailRoute.get('/outbound/:messageId/recipients', companyMember, async (c) => {
  const m = c.var.member
  return answer(c, await outboundMail.draftRecipients(m, c.req.param('messageId')))
})

outboundMailRoute.post('/outbound/:messageId/recipients', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  return answer(c, outboundMail.addTyped(m, c.req.param('messageId'), c.var.body))
})

outboundMailRoute.post('/outbound/:messageId/attachments', companyMember, attachmentBodyLimit, serviceBody, async (c) => {
  const m = c.var.member
  const body = c.var.body
  const ask = documentAsk(body)
  if (ask !== undefined) return answer(c, await outboundMail.askDocument(m, c.req.param('messageId'), ask))
  return answer(c, outboundMail.attach(m, humanWith(body), c.req.param('messageId'), body))
})

outboundMailRoute.delete('/outbound/:messageId/attachments/:sha256', companyMember, async (c) => {
  const m = c.var.member
  return answer(c, outboundMail.detach(m, { kind: 'human' }, c.req.param('messageId'), c.req.param('sha256'), c.req.query('expectedVersion')))
})

outboundMailRoute.get('/outbound/:messageId/attachments/:sha256', companyMember, async (c) => {
  const m = c.var.member
  return attachmentAnswer(c, outboundMail.attachmentFile(m, c.req.param('messageId'), c.req.param('sha256')))
})

outboundMailRoute.post('/outbound/:messageId/send', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  return answer(c, await outboundMail.send(m, c.req.param('messageId'), c.var.body))
})

outboundMailRoute.post('/outbound/:messageId/resolve', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  return answer(c, await outboundMail.resolve(m, c.req.param('messageId'), c.var.body))
})

outboundMailRoute.post('/outbound/:messageId/discard', companyMember, async (c) => {
  const m = c.var.member
  return answer(c, outboundMail.discard(m, c.req.param('messageId')))
})
