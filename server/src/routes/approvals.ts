/**
 * Approval requests (承認のお願い, milestone 4 G6, `.claude/rules/approvals.md`).
 * Mounted at /api/companies/:companyId. **Session only**: approving, sending
 * back and withdrawing are a person's acts — there is no route for the AI's
 * record token (routes/records-ai.ts only lists and reads) nor for any other
 * credential. Rules: services/approvals.ts; contract: shared/types/approvals.ts.
 *
 *   GET  /approvals?scope=mine|to-me&state=pending|any    requests the member may read (no list screen yet: milestone 5)
 *   GET  /approvals/:approvalId                           the card: fixed content, precedents, materials, state
 *   POST /approvals/:approvalId/approve     { hash, reason }   the person who qualifies; runs the operation once
 *   POST /approvals/:approvalId/send-back   { reason }         back to the requester's turn
 *   POST /approvals/:approvalId/withdraw                       the requester
 *   POST /approvals/:approvalId/same-as     { recordId, linkMeeting? }   「これと同じ…です（作らない）」: requester or approver
 *
 * 「見込みの金額はまとめて承認」 (services/approval-batches.ts): the small money changes waiting for the member, one card per window.
 *   GET  /approval-batches                                         the member's cards
 *   POST /approval-batches/:key/approve     { items: [{ id, hash }], reason }   each item through the one approve above
 *   POST /approval-batches/:key/send-back   { ids, reason }                     each item through the one send-back above
 *
 * A request the member may not read (another company's, or not theirs to
 * see) is the same 404 as one that does not exist. A Skill asked to be shared is offered only to an app that
 * says it shows its card (`X-ACB-Approval-Kinds: skill-share`), and the plain approve refuses it
 * (409 SKILL_ASK_NEEDS_APP): it is approved and placed through routes/skill-asks.ts.
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { answerNoStore } from './respond'
import { companyMember, serviceBody } from './guards'
import { APPROVAL_KINDS_HEADER, approvalKindsOf } from '../../shared/types/approvals'

export const approvalsRoute = new Hono()
const { approvals, approvalBatches } = services

approvalsRoute.get('/approvals', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await approvals.list(member, { scope: c.req.query('scope'), state: c.req.query('state') }, approvalKindsOf(c.req.header(APPROVAL_KINDS_HEADER))))
})

approvalsRoute.get('/approvals/:approvalId', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await approvals.get(member, c.req.param('approvalId'), approvalKindsOf(c.req.header(APPROVAL_KINDS_HEADER))))
})

approvalsRoute.post('/approvals/:approvalId/approve', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await approvals.approve(member, c.req.param('approvalId'), c.var.body))
})

approvalsRoute.post('/approvals/:approvalId/send-back', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await approvals.sendBack(member, c.req.param('approvalId'), c.var.body))
})

approvalsRoute.post('/approvals/:approvalId/withdraw', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await approvals.withdraw(member, c.req.param('approvalId')))
})

approvalsRoute.post('/approvals/:approvalId/same-as', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await approvals.sameAs(member, c.req.param('approvalId'), c.var.body))
})

approvalsRoute.get('/approval-batches', companyMember, async (c) => {
  return answerNoStore(c, await approvalBatches.cards(c.var.member))
})

approvalsRoute.post('/approval-batches/:key/approve', companyMember, serviceBody, async (c) => {
  return answerNoStore(c, await approvalBatches.approve(c.var.member, c.req.param('key'), c.var.body))
})

approvalsRoute.post('/approval-batches/:key/send-back', companyMember, serviceBody, async (c) => {
  return answerNoStore(c, await approvalBatches.sendBack(c.var.member, c.req.param('key'), c.var.body))
})
