/**
 * 見守り (services/site-watches.ts): a member's own session only. A path of its own, apart from 任せた催促: an app released
 * before it never asks for one, so it can neither look at a watch nor make one again.
 *
 * Mounted at /api/companies/:companyId:
 *   POST /site-watches                              { pressId, plan }: the plan says its own shape (`kind`, `v`)
 *   GET  /site-watches                              their own: in force, and ended lately
 *   POST /site-watches/:id/stop                     やめる
 *   POST /site-watches/:id/looks                    the member's PC begins to look → { lookId }
 *   POST /site-watches/:id/looks/:lookId/answer     done | not_yet (with the state's short word) | unsure
 */
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { WATCH_LIMITS as L } from '../../shared/core/site-watches'
import { services } from '../composition'
import { answerNoStore, refusal } from './respond'
import { body, companyMember } from './guards'

export const siteWatchesRoute = new Hono()
const { siteWatches } = services

const id = z.string().min(1).max(200)
// Sizes and the shape only: whether it can be watched, and why not, is the service's (in the member's words).
const Plan = z.object({
  kind: z.literal('watch'), v: z.literal(1), recordId: id, title: z.string().max(L.title * 2), until: z.string().max(L.until * 2),
  site: z.string().max(253), keys: z.array(z.string().max(L.key * 2)).max(L.keys * 2), due: z.string().max(10).nullable(),
}).strict()
const Register = z.object({ pressId: z.string().max(200), plan: Plan }).strict()
const said = z.string().max(200).nullable()
const Seen = z.discriminatedUnion('is', [
  z.object({ is: z.literal('done'), said }).strict(),
  z.object({ is: z.literal('not_yet'), said }).strict(),
  z.object({ is: z.literal('unsure') }).strict(),
])

type Refused = Extract<ReturnType<typeof siteWatches.stop>, { ok: false }>
const KINDS: Partial<Record<Refused['refused'], Parameters<typeof refusal>[1]['kind']>> = { not_found: 'not-found', no_record: 'not-found', bad_plan: 'bad-request', bad_press: 'bad-request' }
const answer = <T>(c: Context, r: { ok: true; value: T } | Refused) =>
  answerNoStore(c, r.ok ? r : { ok: false, kind: KINDS[r.refused] ?? 'conflict', body: { error: r.say, code: `WATCH_${r.refused.toUpperCase()}` } })

siteWatchesRoute.post('/site-watches', companyMember, body(Register), c => answer(c, siteWatches.register(c.var.member, c.var.body.plan, c.var.body.pressId)))
siteWatchesRoute.get('/site-watches', companyMember, c => answer(c, { ok: true, value: { watches: siteWatches.listOwn(c.var.member) } }))
siteWatchesRoute.post('/site-watches/:id/stop', companyMember, c => answer(c, siteWatches.stop(c.var.member, c.req.param('id'))))
siteWatchesRoute.post('/site-watches/:id/looks', companyMember, c => answer(c, siteWatches.startLook(c.var.member, c.req.param('id'))))
siteWatchesRoute.post('/site-watches/:id/looks/:lookId/answer', companyMember, body(Seen), c => answer(c, siteWatches.answer(c.var.member, c.req.param('id'), c.req.param('lookId'), c.var.body)))
