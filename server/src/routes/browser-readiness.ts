/**
 * 「ブラウザ操作」's 準備の1枚 (services/browser-readiness.ts; shape shared/types/browser-readiness.ts). The member's session
 * and this PC's key header (`X-ACB-Browser-Device`), as the write gate reads them.
 *
 * Mounted at /api/companies/:companyId:
 *   GET /browser-readiness?host=<domain>&skill=<name or path>   ready, or the one next thing to do (uncached)
 */
import { Hono } from 'hono'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { services } from '../composition'
import { answerNoStore } from './respond'
import { companyMember } from './guards'

export const browserReadinessRoute = new Hono()
const { browserReadiness } = services

browserReadinessRoute.get('/browser-readiness', companyMember, async (c) => {
  const host = c.req.query('host')
  const skill = c.req.query('skill')
  const r = await browserReadiness.check(c.var.member, { ...(host !== undefined ? { host } : {}), ...(skill !== undefined ? { skill } : {}) }, c.req.header(BROWSER_DEVICE_HEADER))
  return answerNoStore(c, r)
})
