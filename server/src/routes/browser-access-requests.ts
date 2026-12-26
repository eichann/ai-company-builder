/**
 * 「サイトを使えるようにする」: the sites a member needs, their level on each and their PC, decided with one press. Rules:
 * services/browser-access-requests.ts; shapes: shared/types/browser-access-requests.ts. A person's session only: no record
 * token reaches these routes, so an AI can neither ask nor decide.
 *
 * Mounted at /api/companies/:companyId:
 *   POST /browser-access-preview               { sites } + the PC's key header: the card, nothing stored
 *   POST /browser-access-requests                       { sites, seen } + the PC's key header
 *   GET  /browser-access-requests                       owners / admins: every request; others: their own
 *   GET  /browser-access-requests/:requestId
 *   POST /browser-access-requests/:requestId/approve    { seen } (owner / admin)
 *   POST /browser-access-requests/:requestId/decline    (owner / admin)
 *   POST /browser-access-requests/:requestId/withdraw   (its asker alone)
 */
import { Hono } from 'hono'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const browserAccessRequestsRoute = new Hono()
const { browserAccessRequests } = services

// Its own segment (not beside /browser-access-requests/:requestId): keeps Hono's RegExpRouter, which the sign-in route's `**` needs.
browserAccessRequestsRoute.post('/browser-access-preview', companyMember, serviceBody, (c) => {
  const r = browserAccessRequests.preview(c.var.member, c.req.header(BROWSER_DEVICE_HEADER), c.var.body)
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})

browserAccessRequestsRoute.post('/browser-access-requests', companyMember, serviceBody, (c) => {
  const r = browserAccessRequests.ask(c.var.member, c.req.header(BROWSER_DEVICE_HEADER), c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserAccessRequestsRoute.get('/browser-access-requests', companyMember, (c) => {
  const r = browserAccessRequests.list(c.var.member)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r })
})

browserAccessRequestsRoute.get('/browser-access-requests/:requestId', companyMember, (c) => {
  const r = browserAccessRequests.get(c.var.member, c.req.param('requestId'))
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})

browserAccessRequestsRoute.post('/browser-access-requests/:requestId/approve', companyMember, serviceBody, (c) => {
  const r = browserAccessRequests.approve(c.var.member, c.req.param('requestId'), c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserAccessRequestsRoute.post('/browser-access-requests/:requestId/decline', companyMember, (c) => {
  const r = browserAccessRequests.decline(c.var.member, c.req.param('requestId'))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserAccessRequestsRoute.post('/browser-access-requests/:requestId/withdraw', companyMember, (c) => {
  const r = browserAccessRequests.withdraw(c.var.member, c.req.param('requestId'))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
