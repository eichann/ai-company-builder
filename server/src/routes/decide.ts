/**
 * 「決めること」 of the new inbox (`.claude/rules/decide-list.md`). Mounted at /api/companies/:companyId; the member's
 * session only — a record token or a run token is no session (401). Rules: services/decide-list.ts; contract
 * shared/types/decide-list.ts.
 *
 *   GET /me/decide         → DecideListAnswer (the member's own, built now; writes nothing);
 *                            `?include=handed` adds 頼まれごと (an app that does not ask gets what it always got);
 *                            another type's work that first came to the member only for an app that reads 頼まれています
 *                            (`?include=handed`, or `X-ACB-Client-Reads: decide-handed`)
 *   GET /me/decide/ai-done → AiDoneAnswer (「AI が済ませたもの」: the member's own messages the AI closed; writes nothing)
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { companyMember } from './guards'
import { APPROVAL_KINDS_HEADER, approvalKindsOf } from '../../shared/types/approvals'
import { CLIENT_READS_HEADER, clientReads, READS_DECIDE_HANDED } from '../../shared/core/client-version'

export const decideRoute = new Hono()
const { decideList } = services

decideRoute.get('/me/decide', companyMember, (c) => {
  c.header('Cache-Control', 'no-store')
  const handed = c.req.query('include') === 'handed'
  return c.json({ success: true, data: decideList.list(c.var.member, {
    handed,
    // An app that asks 頼まれごと reads their wording too (both came with the same build).
    workArrivals: handed || clientReads(c.req.header(CLIENT_READS_HEADER), READS_DECIDE_HANDED),
    // A Skill asked to be shared only for an app that shows its card (approvals.md "Skills asked to be shared").
    skillShare: approvalKindsOf(c.req.header(APPROVAL_KINDS_HEADER)).skillShare,
  }) }, 200)
})

decideRoute.get('/me/decide/ai-done', companyMember, (c) => {
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: decideList.aiDone(c.var.member) }, 200)
})
