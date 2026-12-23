/**
 * 「任せた仕事」 (shared/core/works.ts; contract shared/types/works.ts). Mounted at /api/companies/:companyId. **The member's
 * session only**: a record token or a run token is no session (401) — the AI proposes a work as the app's card and the
 * member's press hands it over. Rules: services/works/.
 *
 *   GET  /me/works?view=mine|check
 *   GET  /me/work-start?kind=&ref=   what may be handed over right now, and the work this card already made
 *   GET  /me/works/:workId
 *   POST /me/works                    { WorkInput, ref?, confirm? } → 201 (the same ref again: the work it made, 201)
 *   POST /me/work-withdraw            { WorkInput with its ref } → the work that press made, or it is kept as dropped
 *   POST /me/works/:workId/confirm    { version, place? }
 *   POST /me/works/:workId/drop       { version }
 *   POST /me/works/:workId/stop
 *
 * Running a work is a run of the run core (subject `work`, 概念の棚卸し 12-21 2-1): its member's cloud runner claims it through its
 * own route (routes/cloud-runner.ts). No route here holds or runs a work (the PC's hold roads were never called by an app and are
 * gone).
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { answer, answerNoStore } from './respond'
import { companyMember, serviceBody } from './guards'

export const worksRoute = new Hono()
const { works } = services

worksRoute.get('/me/works', companyMember, (c) => answerNoStore(c, works.list(c.var.member, c.req.query('view'))))

// Not `/me/works/start`: beside `/me/works/:workId` it makes Hono drop its router for one that reads the app's `**` routes
// (`/api/auth/**`) otherwise (tests/integration/permission-matrix.test.ts).
worksRoute.get('/me/work-start', companyMember, async (c) => answerNoStore(c, await works.start(c.var.member, c.req.query('kind'), c.req.query('ref'))))

worksRoute.get('/me/works/:workId', companyMember, (c) => answerNoStore(c, works.get(c.var.member, c.req.param('workId'))))

worksRoute.post('/me/works', companyMember, serviceBody, async (c) => answer(c, await works.create(c.var.member, c.var.body), 201))

worksRoute.post('/me/work-withdraw', companyMember, serviceBody, (c) => answerNoStore(c, works.withdraw(c.var.member, c.var.body)))

worksRoute.post('/me/works/:workId/confirm', companyMember, serviceBody, async (c) => answerNoStore(c, await works.confirm(c.var.member, c.req.param('workId'), c.var.body)))

worksRoute.post('/me/works/:workId/drop', companyMember, serviceBody, (c) => answerNoStore(c, works.drop(c.var.member, c.req.param('workId'), c.var.body)))

worksRoute.post('/me/works/:workId/stop', companyMember, (c) => answerNoStore(c, works.stop(c.var.member, c.req.param('workId'))))
