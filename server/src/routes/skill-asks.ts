/**
 * 「管理する人に頼む」 (a company with the shared folder; approvals.md "Skills asked to be shared").
 * Mounted at /api/companies/:companyId, session only (asking and placing are a person's acts).
 *
 *   GET  /skill-asks                       the member's own requests, newest per place and name
 *   POST /skill-asks { place, name, files } a Skill the member may not share there, to its checker
 *   GET  /skill-asks/:approvalId/files     the fixed files, for whoever may approve (to place them); an approved
 *                                          one only while neither placed nor superseded by a newer approved one
 *   POST /skill-asks/:approvalId/approve { hash, reason }   「承認して置く」: the only route approving such a request
 *                                          (the plain approve refuses it: an older app would not place it)
 *   GET  /skill-asks/:approvalId/may-place                  asked right before the approver's app writes (approved,
 *                                          not placed, no newer one approved for the same place)
 *   POST /skill-asks/:approvalId/placed { hash }            the approver's app placed exactly those files (once)
 *
 * 断る is the approval's own send-back (routes/approvals.ts).
 */
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { SHELF_LIMITS } from '../../shared/core/skill-shelf'
import type { Context } from 'hono'
import { services } from '../composition'
import type { Outcome } from '../services/outcome'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const skillAsksRoute = new Hono()
const { skillAsks } = services

/** A whole Skill as base64 JSON (as a 公開のお願い: routes/skill-shelf.ts). */
const askBodyLimit = bodyLimit({
  maxSize: Math.ceil(SHELF_LIMITS.skillBytes / 3) * 4 + 512 * 1024,
  onError: c => c.json({ error: `Skill 全体が大きすぎます（${SHELF_LIMITS.skillBytes / 1024 / 1024} MB まで）。`, code: 'SHELF_TOO_LARGE' }, 413),
})

function answer<T>(c: Context, result: Outcome<T>) {
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: result.value })
}

skillAsksRoute.get('/skill-asks', companyMember, (c) => answer(c, skillAsks.mine(c.var.member)))

skillAsksRoute.post('/skill-asks', companyMember, askBodyLimit, serviceBody, async (c) => answer(c, await skillAsks.ask(c.var.member, c.var.body)))

skillAsksRoute.get('/skill-asks/:approvalId/files', companyMember, (c) => answer(c, skillAsks.files(c.var.member, c.req.param('approvalId'))))

skillAsksRoute.post('/skill-asks/:approvalId/approve', companyMember, serviceBody, async (c) =>
  answer(c, await skillAsks.approve(c.var.member, c.req.param('approvalId'), c.var.body)))

skillAsksRoute.get('/skill-asks/:approvalId/may-place', companyMember, (c) => answer(c, skillAsks.mayPlace(c.var.member, c.req.param('approvalId'))))

skillAsksRoute.post('/skill-asks/:approvalId/placed', companyMember, serviceBody, (c) =>
  answer(c, skillAsks.placed(c.var.member, c.req.param('approvalId'), c.var.body)))
