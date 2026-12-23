/**
 * 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval"). Rules: services/browser-skills.ts;
 * shapes: shared/types/browser-skills.ts. Owners / admins only (the service answers 403 to anyone else).
 *
 * Mounted at /api/companies/:companyId:
 *   GET  /browser-skill-approvals          the company Skills with `browser.yaml`, as the server reads them now
 *   POST /browser-skill-approvals          { skill, declarationHash, files, mode }: approve exactly the version seen
 *   POST /browser-skill-approvals/revoke   { skill }: take the approval back
 *   GET  /browser-skill-approvals?steps=   a Skill's steps now, who changed them when, and the steps its approval saw
 *   GET  /browser-skill-approvals?flow=    a browser flow (`flow.yaml`) as read now, its steps' approvals and its own
 *   POST /browser-skill-approvals          { flow, flowHash, children }: approve a flow over exactly the steps' approvals seen
 *   POST /browser-skill-approvals/revoke   { flow }: take a flow's approval back
 * (flows: services/browser-flows.ts, shared/types/browser-flows.ts; a body naming `flow` is a flow's, else a Skill's)
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const browserSkillsRoute = new Hono()
const { browserSkills, browserFlows } = services
/** A body naming a flow (`flow`) is a flow's approval; any other is a Skill's (each service checks its own body exactly). */
const isFlowBody = (body: unknown): boolean => typeof body === 'object' && body !== null && Object.prototype.hasOwnProperty.call(body, 'flow')

browserSkillsRoute.get('/browser-skill-approvals', companyMember, async (c) => {
  const flow = c.req.query('flow')
  const steps = c.req.query('steps')
  const r = flow !== undefined ? await browserFlows.view(c.var.member, flow)
    : steps !== undefined ? await browserSkills.steps(c.var.member, steps)
      : await browserSkills.list(c.var.member)
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})

browserSkillsRoute.post('/browser-skill-approvals', companyMember, serviceBody, async (c) => {
  const r = isFlowBody(c.var.body) ? await browserFlows.approve(c.var.member, c.var.body) : await browserSkills.approve(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserSkillsRoute.post('/browser-skill-approvals/revoke', companyMember, serviceBody, (c) => {
  const r = isFlowBody(c.var.body) ? browserFlows.revoke(c.var.member, c.var.body) : browserSkills.revoke(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

