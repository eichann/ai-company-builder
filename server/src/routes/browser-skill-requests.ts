/**
 * 「会社で使えるようにする」: a member's own Skill draft becomes a company Skill. Rules: services/browser-skill-requests.ts;
 * shapes: shared/types/browser-skill-requests.ts. A person's session only (the app's button, the admin console): no record
 * token reaches these routes, so the consultation AI cannot press.
 *
 * Mounted at /api/companies/:companyId:
 *   POST /browser-skill-drafts/:draftId/company        { expectedVersion }: the press on one's own draft
 *   GET  /browser-skill-requests                       owners / admins: every request; others: their own
 *   GET  /browser-skill-requests/:requestId
 *   POST /browser-skill-requests/:requestId/approve    { mode } (owner / admin)
 *   POST /browser-skill-requests/:requestId/decline    (owner / admin)
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody, stillStanding } from './guards'

export const browserSkillRequestsRoute = new Hono()
const { browserSkillRequests } = services

browserSkillRequestsRoute.post('/browser-skill-drafts/:draftId/company', companyMember, serviceBody, async (c) => {
  const r = await browserSkillRequests.ask(c.var.member, c.req.param('draftId'), c.var.body, () => stillStanding(c))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserSkillRequestsRoute.get('/browser-skill-requests', companyMember, (c) => {
  const r = browserSkillRequests.list(c.var.member)
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})

browserSkillRequestsRoute.get('/browser-skill-requests/:requestId', companyMember, (c) => {
  const r = browserSkillRequests.get(c.var.member, c.req.param('requestId'))
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})

browserSkillRequestsRoute.post('/browser-skill-requests/:requestId/approve', companyMember, serviceBody, async (c) => {
  const r = await browserSkillRequests.approve(c.var.member, c.req.param('requestId'), c.var.body, () => stillStanding(c))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserSkillRequestsRoute.post('/browser-skill-requests/:requestId/decline', companyMember, (c) => {
  const r = browserSkillRequests.decline(c.var.member, c.req.param('requestId'))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
