/**
 * 「返事の下書きを、わたしの書き方に合わせる」 (contract shared/types/writing-style.ts; rules in
 * services/mail/writing-samples.ts): a member's own newest sent messages, read now with their own permission and
 * handed to their PC, which makes and keeps the summary. Nothing is stored; nothing of a message is logged.
 *
 *   GET /me/writing-sources                         the connectors that could hand them, readable or not
 *   GET /me/writing-sources/:connectorId/samples    that connector's samples
 *   GET /me/writing-sources/:connectorId/history    one page of the member's own messages of the last months
 *   PUT /me/writing-history { on }                  the member's history permission on / off (every connector)
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { companyMember, serviceBody, type CompanyEnv } from './guards'
import { refusal } from './respond'

export const writingSamplesRoute = new Hono<CompanyEnv>()
const { writingSamples } = services

writingSamplesRoute.get('/me/writing-sources', companyMember, async (c) => {
  const r = await writingSamples.sources(c.var.member)
  if (!r.ok) return refusal(c, r)
  return c.json({ success: true, data: r.value }, 200)
})

writingSamplesRoute.get('/me/writing-sources/:connectorId/history', companyMember, async (c) => {
  const r = await writingSamples.history(c.var.member, c.req.param('connectorId'), c.req.query('after'), c.req.query('page'))
  c.header('Cache-Control', 'no-store')
  if (!r.ok) return refusal(c, r)
  return c.json({ success: true, data: r.value }, 200)
})

writingSamplesRoute.put('/me/writing-history', companyMember, serviceBody, async (c) => {
  const r = await writingSamples.setHistory(c.var.member, c.var.body)
  if (!r.ok) return refusal(c, r)
  return c.json({ success: true, data: r.value }, 200)
})

writingSamplesRoute.get('/me/writing-sources/:connectorId/samples', companyMember, async (c) => {
  const r = await writingSamples.samples(c.var.member, c.req.param('connectorId'))
  if (!r.ok) return refusal(c, r)
  // The member's own words: never kept by a cache on the way.
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value }, 200)
})
