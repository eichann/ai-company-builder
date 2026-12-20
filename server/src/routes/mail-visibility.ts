/**
 * Who reads a sent mail, as a company setting. Mounted at /api/companies/:companyId.
 * Shapes: shared/types/mail-visibility.ts; rules: services/mail/mail-visibility.ts (outbound-mail.md "Who reads a sent mail").
 *
 *   GET  /mail-visibility   { level, updatedAt, updatedByName } (owner/admin)
 *   PUT  /mail-visibility   { level, confirmWiden? } (owner/admin); widening without confirmWiden → 409
 *                           MAIL_VISIBILITY_CONFIRM_WIDEN, nothing changed
 *
 * Non-members get 404 like every company route.
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const mailVisibilityRoute = new Hono()
const { mailVisibility } = services

mailVisibilityRoute.get('/mail-visibility', companyMember, async (c) => {
  const result = mailVisibility.get(c.var.member)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

mailVisibilityRoute.put('/mail-visibility', companyMember, serviceBody, async (c) => {
  const result = mailVisibility.update(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})
