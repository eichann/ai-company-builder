/**
 * 「任せた仕事」 (shared/core/works.ts; contract shared/types/works.ts). Mounted at /api/companies/:companyId. **The member's
 * session only**: a record token or a run token is no session (401) — the AI proposes a work as the app's card and the
 * member's press hands it over. Rules: services/works/.
 *
 *   GET  /me/works?view=mine|check
 *   GET  /me/works/:workId
 *   POST /me/works                    { WorkInput, ref?, confirm? } → 201 (the same ref again: the work it made, 201)
 *   POST /me/works/:workId/confirm    { version, place? }
 *   POST /me/works/:workId/drop       { version }
 *   POST /me/works/:workId/stop
 *
 * The member's PC (its app, with the session) runs a work it takes:
 *   POST /me/works/:workId/claim      take a waiting work → its hold's `leaseId` (refused while the member's unattended AI is stopped)
 *   POST /me/works/:workId/report     { leaseId, progress? } how far it got; renews the hold
 *   POST /me/works/:workId/finish     { leaseId } done: it waits for its checker
 *   POST /me/works/:workId/release    { leaseId } the PC lets go (closing, ［クラウドで続行］): it waits again, for the cloud if allowed
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { answer, answerNoStore } from './respond'
import { companyMember, serviceBody } from './guards'

export const worksRoute = new Hono()
const { works } = services

worksRoute.get('/me/works', companyMember, (c) => answerNoStore(c, works.list(c.var.member, c.req.query('view'))))

worksRoute.get('/me/works/:workId', companyMember, (c) => answerNoStore(c, works.get(c.var.member, c.req.param('workId'))))

worksRoute.post('/me/works', companyMember, serviceBody, async (c) => answer(c, await works.create(c.var.member, c.var.body), 201))

worksRoute.post('/me/works/:workId/confirm', companyMember, serviceBody, async (c) => answerNoStore(c, await works.confirm(c.var.member, c.req.param('workId'), c.var.body)))

worksRoute.post('/me/works/:workId/drop', companyMember, serviceBody, (c) => answerNoStore(c, works.drop(c.var.member, c.req.param('workId'), c.var.body)))

worksRoute.post('/me/works/:workId/stop', companyMember, (c) => answerNoStore(c, works.stop(c.var.member, c.req.param('workId'))))

worksRoute.post('/me/works/:workId/claim', companyMember, (c) => answerNoStore(c, works.claim(c.var.member, c.req.param('workId'))))

worksRoute.post('/me/works/:workId/report', companyMember, serviceBody, (c) => answerNoStore(c, works.report(c.var.member, c.req.param('workId'), c.var.body)))

worksRoute.post('/me/works/:workId/finish', companyMember, serviceBody, (c) => answerNoStore(c, works.finish(c.var.member, c.req.param('workId'), c.var.body)))

worksRoute.post('/me/works/:workId/release', companyMember, serviceBody, (c) => answerNoStore(c, works.release(c.var.member, c.req.param('workId'), c.var.body)))
