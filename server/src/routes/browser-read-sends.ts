/**
 * The sends a member showed so a site's screen can be read while the AI operates. Mounted at /api/companies/:companyId.
 * Rules: services/browser-read-sends.ts; shapes: shared/types/browser-read-sends.ts. A person's session only (no
 * record-token route; no AI tool calls these).
 *
 *   POST   /agent-browser/read-sends        + this PC's key header; { site, rule }: the member keeps one of their own
 *   GET    /agent-browser/read-sends        the caller's own; an owner / admin: everyone's
 *   DELETE /agent-browser/read-sends/:id    one's own, or any as owner / admin
 */
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { BROWSER_READ_SEND_LIMITS } from '../../shared/core/browser-read-send'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const browserReadSendsRoute = new Hono()
const { browserReadSends, agentPolicy } = services

/** A rule's own limit plus room for the envelope. */
const keepBodyLimit = bodyLimit({
  maxSize: BROWSER_READ_SEND_LIMITS.rule + 4096,
  onError: c => c.json({ error: 'Request body is too large' }, 413),
})

browserReadSendsRoute.post('/agent-browser/read-sends', companyMember, keepBodyLimit, serviceBody, (c) => {
  const member = c.var.member
  const result = browserReadSends.keep(member, c.req.header(BROWSER_DEVICE_HEADER), c.var.body)
  if (!result.ok) return refusal(c, result)
  agentPolicy.announce(member.companyId)
  return c.json({ success: true, data: result.value }, 201)
})

browserReadSendsRoute.get('/agent-browser/read-sends', companyMember, (c) => {
  const result = browserReadSends.list(c.var.member)
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: result.value })
})

browserReadSendsRoute.delete('/agent-browser/read-sends/:id', companyMember, (c) => {
  const member = c.var.member
  const result = browserReadSends.remove(member, c.req.param('id'))
  if (!result.ok) return refusal(c, result)
  agentPolicy.announce(member.companyId)
  return c.json({ success: true, data: result.value })
})
