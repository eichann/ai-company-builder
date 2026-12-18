/**
 * 気づき, the watch (orchestrator design 2026-11-28 §3-8; `.claude/rules/notifications.md` "気づき").
 * Mounted at /api/companies/:companyId; the member's session only — a record token or a run token is no
 * session (401), so no AI marks or reads them here. Rules: services/insights.ts; contract
 * shared/types/insights.ts.
 *
 *   GET  /me/insights?tuning=<JSON>       → InsightsAnswer (the member's own, built now; writes nothing)
 *   POST /me/insights-review { tuning? }  → InsightsAnswer (the review: the new ones put at the head, counted once)
 *       `tuning`: the member's own tuning from their app (`readInsightTuning`); left out = the defaults; refused → 400
 *       `BAD_INSIGHT_TUNING`.
 *   POST /me/insights/:key/snooze        { until }    → InsightMarkAnswer
 *   POST /me/insights/:key/dismiss       { reason? }  → InsightMarkAnswer
 *   POST /me/insights/:key/acted         { action }   → InsightMarkAnswer (counted only)
 *   POST /me/insights-mute               { kind, on } → InsightMuteAnswer
 *   GET  /insight-counts                              → InsightCountsAnswer (owners and admins: per-kind day totals
 *                                                       only, days that are over, each figure from 5 members; others 403)
 *
 * `insights-review` and `insights-mute` have their own segments: a static segment beside `:key` would make Hono's RegExpRouter fall
 * back (server.md "Route paths keep Hono's RegExpRouter").
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { INSIGHT_TUNING_MAX_LENGTH } from '../../shared/core/insights'
import { companyMember, optionalServiceBody, serviceBody } from './guards'

export const insightsRoute = new Hono()
const { insights } = services
/** A review's `{ tuning }` (the tuning as long as the query may carry it) or 確認した's `{}`: nothing longer is read. */
const INSIGHT_BODY_MAX_CHARS = INSIGHT_TUNING_MAX_LENGTH + 32

// The member's tuning comes with each read (kept in their app, never on the server): `?tuning=<JSON>`.
insightsRoute.get('/me/insights', companyMember, (c) => {
  const tuning = insights.tuningOf({ query: c.req.query('tuning') })
  if (!tuning.ok) return refusal(c, tuning)
  return c.json({ success: true, data: insights.list(c.var.member, tuning.value) }, 200)
})

// A POST, not part of the GET: a GET is never a write (another site can make a browser send one). The session
// cookie is SameSite=Lax, so a cross-site POST arrives without it (401); the app sends it from its main process.
insightsRoute.post('/me/insights-review', companyMember, optionalServiceBody(INSIGHT_BODY_MAX_CHARS), (c) => {
  const tuning = insights.tuningOf({ body: c.var.body })
  if (!tuning.ok) return refusal(c, tuning)
  return c.json({ success: true, data: insights.review(c.var.member, tuning.value) }, 200)
})

insightsRoute.post('/me/insights/:key/snooze', companyMember, serviceBody, (c) => {
  const r = insights.snooze(c.var.member, c.req.param('key'), c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }, 200) : refusal(c, r)
})

insightsRoute.post('/me/insights/:key/dismiss', companyMember, serviceBody, (c) => {
  const r = insights.dismiss(c.var.member, c.req.param('key'), c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }, 200) : refusal(c, r)
})

insightsRoute.post('/me/insights/:key/checked', companyMember, optionalServiceBody(INSIGHT_BODY_MAX_CHARS), (c) => {
  const r = insights.checked(c.var.member, c.req.param('key'), c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }, 200) : refusal(c, r)
})

insightsRoute.post('/me/insights/:key/acted', companyMember, serviceBody, (c) => {
  const r = insights.acted(c.var.member, c.req.param('key'), c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }, 200) : refusal(c, r)
})

insightsRoute.post('/me/insights-mute', companyMember, serviceBody, (c) => {
  const r = insights.mute(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }, 200) : refusal(c, r)
})

insightsRoute.get('/insight-counts', companyMember, (c) => {
  const r = insights.counts(c.var.member)
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value }, 200)
})
