/**
 * The AI action log (monitoring M1). Mounted at /api/companies/:companyId.
 * Shapes: shared/types/agent-events.ts; rules: services/agent-events.ts.
 *
 *   POST /agent-events                              any member: their app's events
 *                                                   ({ events }, ≤ 200; user = session)
 *   GET  /agent-events?from&to&userId&category&decision&conversationId&q&cursor&limit
 *                                                   page, newest first (owner/admin;
 *                                                   managers when the settings allow,
 *                                                   their departments' part, masked)
 *   GET  /agent-events/summary?from&to&tzOffsetMinutes
 *                                                   counts per member and day
 *   GET  /agent-events/sandbox?from&to              what the AI sandbox blocks / would block,
 *                                                   by host, skill, secret place (owner/admin)
 *   GET  /agent-events/settings                     retention + viewers + history (owner/admin)
 *   PUT  /agent-events/settings                     { retentionDays?, viewers? } (owner/admin)
 *   GET  /agent-events/settings/retention-preview?days=N   what N days would delete
 *   GET  /agent-events/viewers?mode=                who would see the log (owner/admin)
 *
 * Non-members get 404 like every company route. Event contents are never logged.
 */
import { Hono } from 'hono'
import { CLIENT_VERSION_HEADER } from '../lib/client-activity'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody, standingAfterAwait } from './guards'
import { bodyLimit } from 'hono/body-limit'

export const agentEventsRoute = new Hono()
const { agentEvents } = services

/** 200 events of metadata are far below this; anything larger is not from the app. */
const MAX_BODY_BYTES = 1024 * 1024

/** Read only up to MAX_BODY_BYTES, also when the body does not say its length (chunked: audit #10). */
const eventsBodyLimit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: c => c.json({ error: 'Request body too large' }, 413) })

agentEventsRoute.post('/agent-events', companyMember, eventsBodyLimit, async (c) => {
  const declared = Number(c.req.header('Content-Length') ?? 0)
  if (declared > MAX_BODY_BYTES) return c.json({ error: 'Request body too large' }, 413)
  const text = await c.req.text()
  // The body was awaited: the member as they are now (the body guards' one re-read).
  const gone = await standingAfterAwait(c)
  if (gone) return gone
  const member = c.var.member
  if (text.length > MAX_BODY_BYTES) return c.json({ error: 'Request body too large' }, 413)
  let body: unknown
  try { body = JSON.parse(text) } catch { return c.json({ error: 'Invalid JSON body' }, 400) }
  const result = agentEvents.ingest(member, body, c.req.header(CLIENT_VERSION_HEADER) ?? null)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

agentEventsRoute.get('/agent-events', companyMember, async (c) => {
  const member = c.var.member
  const result = agentEvents.list(member, c.req.query())
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

agentEventsRoute.get('/agent-events/summary', companyMember, async (c) => {
  const member = c.var.member
  const result = agentEvents.summary(member, c.req.query())
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

agentEventsRoute.get('/agent-events/sandbox', companyMember, async (c) => {
  const member = c.var.member
  const result = agentEvents.sandboxImpact(member, c.req.query())
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

agentEventsRoute.get('/agent-events/settings', companyMember, async (c) => {
  const member = c.var.member
  const result = agentEvents.settings(member)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

agentEventsRoute.put('/agent-events/settings', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  const result = agentEvents.updateSettings(member, c.var.body) // not JSON → null → the service answers 400
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

agentEventsRoute.get('/agent-events/settings/retention-preview', companyMember, async (c) => {
  const member = c.var.member
  const result = agentEvents.retentionPreview(member, c.req.query('days'))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

agentEventsRoute.get('/agent-events/viewers', companyMember, async (c) => {
  const member = c.var.member
  const result = agentEvents.viewers(member, c.req.query('mode'))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})
