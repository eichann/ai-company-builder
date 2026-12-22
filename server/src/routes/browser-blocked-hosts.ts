/**
 * 「外部の読み込み先」 a registered domain's pages tried to load and a member's window refused. Mounted at
 * /api/companies/:companyId. Rules: services/browser-blocked-hosts.ts; shapes: shared/types/browser-blocked-hosts.ts.
 *
 *   POST /agent-browser/blocked-hosts          { site, found } (a member who may use the site: their app reports)
 *   GET  /agent-browser/blocked-hosts          what waits (owner/admin)
 *   POST /agent-browser/blocked-hosts/decide   { site, host, kind, add } (owner/admin)
 *
 * Adding changes the domain's 「詳しい設定」, so it is announced like the form's save. Non-members get 404.
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const browserBlockedHostsRoute = new Hono()
const { browserBlockedHosts, agentPolicy } = services

browserBlockedHostsRoute.post('/agent-browser/blocked-hosts', companyMember, serviceBody, async (c) => {
  const result = browserBlockedHosts.report(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

browserBlockedHostsRoute.get('/agent-browser/blocked-hosts', companyMember, async (c) => {
  const result = browserBlockedHosts.list(c.var.member)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

browserBlockedHostsRoute.post('/agent-browser/blocked-hosts/decide', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  const result = browserBlockedHosts.decide(member, c.var.body)
  if (!result.ok) return refusal(c, result)
  agentPolicy.announce(member.companyId)
  return c.json({ success: true, data: result.value })
})
