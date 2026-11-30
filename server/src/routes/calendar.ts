/**
 * The member's own calendar (`.claude/rules/calendar.md`), mounted at
 * /api/companies/:companyId. Contract: shared/types/calendar.ts; rules:
 * services/calendar.ts.
 *
 *   GET /me/calendar/today       any member: my own meetings today (the company's day),
 *                                read now with my own permission; nothing stored
 *   GET /me/calendar/upcoming    any member: my own events from today, `?days=` 1…14
 *                                (default 14; else 400), for とまり's tool (N10); a private
 *                                event answers its time only; nothing stored
 *
 * No permission / the connection off or stopped → 200 with an empty list and a
 * reason, not an error. `Cache-Control: no-store`. Non-members get 404 like every
 * company route.
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember } from './guards'

export const calendarRoute = new Hono()
const { calendar } = services

calendarRoute.get('/me/calendar/today', companyMember, async (c) => {
  const result = await calendar.today(c.var.member)
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

calendarRoute.get('/me/calendar/upcoming', companyMember, async (c) => {
  const result = await calendar.upcoming(c.var.member, c.req.query('days'))
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})
