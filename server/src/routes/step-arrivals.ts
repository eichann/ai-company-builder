/**
 * A business plugin's steps started by what arrives from outside (rules: services/plugins/step-arrivals.ts; contract:
 * shared/types/step-arrivals.ts). What the member's PC may take is listed beside the steps records wait at (routes/plugin-steps.ts
 * `GET /me/plugin-step-turns`, under `arrivals`) and taken here: an app that does not know them neither sees nor takes one.
 *
 *   stepArrivalsRoute (session, /api/companies/:companyId):
 *     POST /step-arrival-claims { arrivalId, deviceId, conversationId }   takes one: the run, its record and step
 *     GET  /plugins/:pluginId/step-arrivals           owners / admins: how many never started, and why (numbers only)
 *   recordsAiArrivalRoute (record token, /api/records-ai/arrival):
 *     GET  /                                          what arrived, for the run it started
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { aiReads, companyMember, serviceBody, type CompanyEnv, type RecordTokenEnv } from './guards'
import { answerNoStore, refusal } from './respond'

const { stepArrivals } = services

export const stepArrivalsRoute = new Hono<CompanyEnv>()

stepArrivalsRoute.post('/step-arrival-claims', companyMember, serviceBody, async (c) => {
  const result = await stepArrivals.claim(c.var.member, c.var.body, c.req.header('X-ACB-Client-Version') ?? null)
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value }, result.value.created ? 201 : 200)
})

stepArrivalsRoute.get('/plugins/:pluginId/step-arrivals', companyMember, (c) => answerNoStore(c, stepArrivals.counts(c.var.member, c.req.param('pluginId'))))

export const recordsAiArrivalRoute = new Hono<RecordTokenEnv>()

recordsAiArrivalRoute.get('/', aiReads, async (c) => {
  const h = c.var.holder
  return answerNoStore(c, await stepArrivals.signal(h.member, h.run?.id ?? null))
})
