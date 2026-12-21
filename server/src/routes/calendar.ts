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
 *   GET /me/calendar/others      any member: my own list of other people's calendars to read
 *                                (「見る予定」, shared/core/calendar-others.ts) — addresses only
 *   POST /me/calendar/others     `{ calendar }`: put one on my list (of the company's domain,
 *                                only when the calendar service shows it to me now)
 *   DELETE /me/calendar/others   `{ calendar }`: take one off my list
 *
 * No permission / the connection off or stopped → 200 with an empty list and a
 * reason, not an error. `Cache-Control: no-store`. Non-members get 404 like every
 * company route.
 *
 *   recordsAiCalendarRoute (record token, /api/records-ai/calendar; a read token is enough):
 *   GET /busy?from=&to=          the member's AI: when the token's member is taken, the times only
 *                                (calendar.md "Free slots for the AI"); inside a plugin step's run
 *                                only when the step declares `calendar.read`
 *   GET /others?from=&to=        the member's AI: the calendars on the member's list, read now with
 *                                the member's own permission (a calendar not shown to them now is
 *                                left out, its name too); stopped by the stop of outside reads;
 *                                inside a plugin step's run, refused (no step declares `CALENDAR_OTHERS_ROLE`)
 */
import { Hono } from 'hono'
import { AI_STOPPED_WORDS, aiStopCovers } from '../../shared/core/agent-stop'
import { CALENDAR_OTHERS_ROLE } from '../../shared/core/calendar-others'
import { services } from '../composition'
import { refusal } from './respond'
import { aiReads, companyMember, serviceBody, type RecordTokenEnv } from './guards'
import { connectorRoleRefusal, tokenHeld } from './record-ai-auth'

export const calendarRoute = new Hono()
const { calendar, agentStops } = services
/** Other people's calendars (wired in composition/meetings.ts; never absent there). */
const calendarOthers = calendar.others!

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

calendarRoute.get('/me/calendar/others', companyMember, (c) => {
  const result = calendarOthers.list(c.var.member)
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

calendarRoute.post('/me/calendar/others', companyMember, serviceBody, async (c) => {
  const result = await calendarOthers.add(c.var.member, c.var.body)
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

calendarRoute.delete('/me/calendar/others', companyMember, serviceBody, (c) => {
  // In the body, never the URL: an address is not left in a proxy's access log.
  const b = c.var.body
  const result = calendarOthers.remove(c.var.member, typeof b === 'object' && b !== null ? (b as { calendar?: unknown }).calendar : undefined)
  c.header('Cache-Control', 'no-store')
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

recordsAiCalendarRoute.get('/others', aiReads, async (c) => {
  const h = c.var.holder
  c.header('Cache-Control', 'no-store')
  // Its own gate name, never `calendar` or `calendar.read`: a plugin step that declared reading the member's own
  // calendar does not thereby read colleagues' (no step declares this one: a step's run is refused).
  const gate = await connectorRoleRefusal(c, h, CALENDAR_OTHERS_ROLE)
  if (gate) return gate
  // An outside read for the AI: the emergency stop of outside reads stops it, as the other reads with the member's Google.
  const stopped = () => aiStopCovers(agentStops.policyFor(h.member), 'connector-read')
  if (stopped()) return c.json({ error: AI_STOPPED_WORDS, code: 'ACB_STOPPED' }, 403)
  // The token and the stop asked again after the reads (stopped, revoked, its member gone meanwhile → nothing answered).
  const result = await calendarOthers.read(h.member, c.req.query('from'), c.req.query('to'), () => tokenHeld(c, h) && !stopped())
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})
