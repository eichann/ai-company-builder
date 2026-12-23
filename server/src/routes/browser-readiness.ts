/**
 * 「ブラウザ操作」's 準備の1枚 (services/browser-frames.ts `readiness`, beside the write gate it mirrors; shape shared/types/browser-readiness.ts). The member's session
 * and this PC's key header (`X-ACB-Browser-Device`), as the write gate reads them.
 *
 * Mounted at /api/companies/:companyId:
 *   GET /browser-readiness?host=<domain>&skill=<name or path>   ready, or the one next thing to do (uncached)
 *   POST /browser-readiness/ask   { host?, skill? }   ask the owners and admins for their part (services/browser-frames.ts `ask`)
 */
import { Hono } from 'hono'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { services } from '../composition'
import { answerNoStore } from './respond'
import { companyMember, serviceBody } from './guards'

export const browserReadinessRoute = new Hono()
const { browserFrames } = services

browserReadinessRoute.get('/browser-readiness', companyMember, async (c) => {
  const host = c.req.query('host')
  const skill = c.req.query('skill')
  const r = await browserFrames.readiness(c.var.member, { ...(host !== undefined ? { host } : {}), ...(skill !== undefined ? { skill } : {}) }, c.req.header(BROWSER_DEVICE_HEADER))
  return answerNoStore(c, r)
})

browserReadinessRoute.post('/browser-readiness/ask', companyMember, serviceBody, async (c) => {
  const body = c.var.body
  const field = (k: string) => {
    const v = body && typeof body === 'object' ? (body as Record<string, unknown>)[k] : undefined
    return typeof v === 'string' ? v : undefined
  }
  const host = field('host')
  const skill = field('skill')
  const r = await browserFrames.ask(c.var.member, { ...(host !== undefined ? { host } : {}), ...(skill !== undefined ? { skill } : {}) }, c.req.header(BROWSER_DEVICE_HEADER))
  return answerNoStore(c, r)
})
