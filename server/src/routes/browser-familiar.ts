/**
 * Browser sends that may leave without the person's press. Rules: services/browser-familiar.ts; shapes:
 * shared/types/browser-familiar.ts. The member's session only: none of it is in AI_ROUTES.
 *
 * Mounted at /api/companies/:companyId:
 *   GET  /browser-send-free-marks?skill=                 owners / admins: the marks on the Skill's approval in force
 *   POST /browser-send-free-marks                        { skill, approval, frame, changing, undoWords, inHouse: true,
 *                                                        noMoney: true }
 *   POST /browser-send-free-marks/end                    { approval, frame }
 *   GET  /browser-send-free-permissions                  the member's own, in force
 *   GET  /browser-send-free-permissions/ask?run=&write=  after a send of their own: whether to ask
 *   POST /browser-send-free-permissions                  { run, write, answer: free | press } (free: this PC's key)
 *   POST /browser-send-free-permissions/end              { id }
 *   POST /browser-send-wrongs                            { run, write, said: differs | wrong }: once per send, pressed or not
 */
import { Hono } from 'hono'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const browserFamiliarRoute = new Hono()
const browserFamiliar = services.browserFrames.familiar

browserFamiliarRoute.get('/browser-send-free-marks', companyMember, async (c) => {
  const r = await browserFamiliar.marks(c.var.member, c.req.query('skill'))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
browserFamiliarRoute.post('/browser-send-free-marks', companyMember, serviceBody, async (c) => {
  const r = await browserFamiliar.mark(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }, 201) : refusal(c, r)
})
browserFamiliarRoute.post('/browser-send-free-marks/end', companyMember, serviceBody, (c) => {
  const r = browserFamiliar.endMark(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
browserFamiliarRoute.get('/browser-send-free-permissions', companyMember, (c) => {
  const r = browserFamiliar.permissions(c.var.member)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
browserFamiliarRoute.get('/browser-send-free-permissions/ask', companyMember, (c) => {
  const r = browserFamiliar.ask(c.var.member, c.req.query('run'), Number(c.req.query('write')))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
browserFamiliarRoute.post('/browser-send-free-permissions', companyMember, serviceBody, (c) => {
  const r = browserFamiliar.answer(c.var.member, c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
browserFamiliarRoute.post('/browser-send-wrongs', companyMember, serviceBody, (c) => {
  const r = browserFamiliar.wrong(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
browserFamiliarRoute.post('/browser-send-free-permissions/end', companyMember, serviceBody, (c) => {
  const r = browserFamiliar.endPermission(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
