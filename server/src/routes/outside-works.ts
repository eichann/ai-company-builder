/**
 * Outside works (`.claude/rules/outside-works.md`; rules in services/outside-works.ts): one piece of work about one
 * outside subject, its read and its one draft, pinned to that subject by the server.
 *
 *   outsideWorksRoute (session, /api/companies/:companyId):
 *     POST /plugins/:pluginId/outside-works { work, subject }   a person starts a work (they may use the read call)
 *     GET  /outside-works/:workId                               its responsible member or an owner / admin
 *     POST /outside-works/:workId/reconcile                     ask again whether a lost write was applied
 *     POST /plugins/:pluginId/polls/:poll/run                   owners / admins: read the connector's events list now
 *     GET  /outside-works?scope=mine|all                        the member's own works (as responsible) / every work (owners / admins)
 *     GET  /outside-work-routes                                 owners / admins: who each kind's events go to
 *     GET  /outside-work-counts?days=                           owners / admins: how each kind's works ended, per day (outside-work-counts.ts)
 *     PUT  /plugins/:pluginId/works/:work/route { responsibleUserId, enabled }   owners / admins
 *     GET  /me/outside-work-turns                               the member's event-started works their PC may run now
 *     POST /outside-work-claims { workId, deviceId, conversationId }   their app claims one (the run core, subject `outside-work`)
 *     POST /outside-works/:workId/close                         「片付け」 a stopped work (its responsible member or an owner / admin)
 *   recordsAiOutsideWorksRoute (record token, /api/records-ai/outside-works): the responsible member's AI
 *     POST /:workId/read     (a read token is enough) the work's own subject; the server fills `{id}`
 *     POST /:workId/context/:name  (a read token, the work's own run only) { id?, input?, cursor? } — a read around it
 *     POST /:workId/write    (an act token) { input } — the server fills the subject and the version read
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import { services } from '../composition'
import type { Outcome } from '../services/outcome'
import { aiActs, aiReads, companyMember, serviceBody, type CompanyEnv, type RecordTokenEnv } from './guards'
import { aiActor } from './record-ai-auth'
import { refusal } from './respond'

const { outsideWorks, outsideWorkCounts, outsidePolls } = services

function answer<T>(c: Context, result: Outcome<T>) {
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
}

export const outsideWorksRoute = new Hono<CompanyEnv>()

outsideWorksRoute.post('/plugins/:pluginId/outside-works', companyMember, serviceBody, async (c) =>
  answer(c, await outsideWorks.create(c.var.member, c.req.param('pluginId'), c.var.body)))

outsideWorksRoute.post('/plugins/:pluginId/polls/:poll/run', companyMember, async (c) =>
  answer(c, await outsidePolls.run(c.var.member, c.req.param('pluginId'), c.req.param('poll'))))

// The responsible member's app (outside-works.md "The responsible member's PC"): its works to run, and the claim of one.
outsideWorksRoute.get('/me/outside-work-turns', companyMember, async (c) => answer(c, await outsideWorks.turns(c.var.member)))

outsideWorksRoute.post('/outside-work-claims', companyMember, serviceBody, async (c) => {
  const result = await outsideWorks.claim(c.var.member, c.var.body, c.req.header('X-ACB-Client-Version') ?? null)
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value }, result.value.created ? 201 : 200)
})

outsideWorksRoute.get('/outside-works', companyMember, (c) =>
  answer(c, outsideWorks.list(c.var.member, c.req.query('scope'), { pluginId: c.req.query('pluginId'), before: c.req.query('before') })))

outsideWorksRoute.get('/outside-work-routes', companyMember, async (c) => answer(c, await outsideWorks.routes(c.var.member)))

// How the event-started works ended, per kind and company day, as they stand now (owners / admins; never a person).
outsideWorksRoute.get('/outside-work-counts', companyMember, async (c) => answer(c, await outsideWorkCounts.counts(c.var.member, c.req.query('days'))))

outsideWorksRoute.put('/plugins/:pluginId/works/:work/route', companyMember, serviceBody, async (c) =>
  answer(c, await outsideWorks.setRoute(c.var.member, c.req.param('pluginId'), c.req.param('work'), c.var.body)))

outsideWorksRoute.post('/outside-works/:workId/close', companyMember, async (c) => answer(c, await outsideWorks.close(c.var.member, c.req.param('workId'))))

outsideWorksRoute.get('/outside-works/:workId', companyMember, async (c) => answer(c, await outsideWorks.get(c.var.member, c.req.param('workId'))))

outsideWorksRoute.post('/outside-works/:workId/reconcile', companyMember, async (c) => answer(c, await outsideWorks.reconcile(c.var.member, c.req.param('workId'))))

export const recordsAiOutsideWorksRoute = new Hono<RecordTokenEnv>()

recordsAiOutsideWorksRoute.post('/:workId/read', aiReads, async (c) => {
  const h = c.var.holder
  return answer(c, await outsideWorks.read(h.member, aiActor(c, h), c.req.param('workId')))
})

// A read around the work its kind declares (outside-works.md "Reads around a work"): only from the work's own run.
recordsAiOutsideWorksRoute.post('/:workId/context/:name', aiReads, serviceBody, async (c) => {
  const h = c.var.holder
  return answer(c, await outsideWorks.context(h.member, aiActor(c, h), c.req.param('workId'), c.req.param('name'), c.var.body))
})

recordsAiOutsideWorksRoute.post('/:workId/write', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  return answer(c, await outsideWorks.write(h.member, aiActor(c, h), c.req.param('workId'), c.var.body))
})
