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
 *
 *   POST /me/calendar/entries/:id/check, PUT and DELETE /me/calendar/entries/:id
 *                                any member, **session only** (the member's press on a consultation's card): whether
 *                                the proposed event is there / overlaps, put it on my own calendar, take it away
 *                                (services/calendar.ts). No record token reaches them.
 *
 *   recordsAiCalendarRoute (record token, /api/records-ai/calendar; a read token is enough):
 *   GET /busy?from=&to=          the member's AI: when the token's member is taken, the times only
 *                                (calendar.md "Free slots for the AI"); inside a plugin step's run
 *                                only when the step declares `calendar.read`
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { aiReads, companyMember, serviceBody, type RecordTokenEnv } from './guards'
import { connectorRoleRefusal } from './record-ai-auth'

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

calendarRoute.post('/me/calendar/entries/:entryId/check', companyMember, serviceBody, async (c) => {
  const result = await calendar.checkEntry(c.var.member, c.req.param('entryId'), c.var.body)
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

calendarRoute.put('/me/calendar/entries/:entryId', companyMember, serviceBody, async (c) => {
  const result = await calendar.putEntry(c.var.member, c.req.param('entryId'), c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

calendarRoute.delete('/me/calendar/entries/:entryId', companyMember, async (c) => {
  const result = await calendar.removeEntry(c.var.member, c.req.param('entryId'))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

export const recordsAiCalendarRoute = new Hono<RecordTokenEnv>()

recordsAiCalendarRoute.get('/busy', aiReads, async (c) => {
  const h = c.var.holder
  c.header('Cache-Control', 'no-store')
  const gate = await connectorRoleRefusal(c, h, 'calendar.read')
  if (gate) return gate
  const result = await calendar.busy(h.member, c.req.query('from'), c.req.query('to'))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})
