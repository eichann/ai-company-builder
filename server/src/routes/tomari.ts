/**
 * とまりの数 (the とまり entrance design 2026-11-30 §8-3, piece T16; `notifications.md` "とまりの数"). Mounted at
 * /api/companies/:companyId; the member's session only — a record token or a run token is no session (401), so no
 * AI reports or reads them. Rules: services/tomari-counts.ts; contract shared/types/tomari-counts.ts.
 *
 *   POST /me/tomari-counts  { day, counts } → TomariCountReportAnswer (one finished day's counts; once per member and day)
 *   GET  /tomari-counts                     → TomariCountsAnswer (owners and admins: per-metric day totals, each figure
 *                                             from 5 members, only days no report can change; others 403)
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const tomariRoute = new Hono()
const { tomariCounts } = services

tomariRoute.post('/me/tomari-counts', companyMember, serviceBody, (c) => {
  const r = tomariCounts.report(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }, 200) : refusal(c, r)
})

tomariRoute.get('/tomari-counts', companyMember, (c) => {
  const r = tomariCounts.counts(c.var.member)
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value }, 200)
})
