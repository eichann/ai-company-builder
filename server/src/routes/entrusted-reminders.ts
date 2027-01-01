/**
 * 任せた催促 (services/mail/entrusted-reminders.ts): what a member entrusts, sees and stops themselves. A person's own
 * session only (no record-token route exists): an AI writes the texts, a person entrusts them.
 *
 * Mounted at /api/companies/:companyId:
 *   POST /entrusted-reminders-preview        a plan → what the screen shows, whole, and its hash; keeps nothing
 *   POST /entrusted-reminders                { plan, shownHash, pressId }: the member's one press on what they were shown
 *   GET  /entrusted-reminders                their own: in force, and ended lately
 *   POST /entrusted-reminders/:id/subject    { subject }: what is looked at outside, known only after the press; once
 *   POST /entrusted-reminders/:id/stop       止める
 *   POST /entrusted-reminders/:id/looks      { reading? }: the member's PC begins to look at the thing → { lookId }
 *   POST /entrusted-reminders/:id/looks/:lookId/answer   { subject, standing, reading? }: what it saw; the server decides
 *                                            whether anything leaves, and sends it. `reading` must be the entrusted one;
 *                                            of a searched one also `askedBy` (the page's own word, or null)
 */
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { REMINDER_LIMITS as L } from '../../shared/core/entrusted-reminders'
import { services } from '../composition'
import { answerNoStore, refusal } from './respond'
import { body, companyMember } from './guards'

export const entrustedRemindersRoute = new Hono()
const { entrustedReminders } = services

const id = z.string().min(1).max(200)
const name = z.string().max(L.name * 2)
// Sizes only: whether it can be entrusted, and why not, is the service's (it says so in the member's words).
const reading = z.string().max(80).optional()
const Plan = z.object({
  reading,
  site: z.string().max(253).optional(),
  title: z.string().max(L.title * 2), recordId: id, subject: z.string().max(L.subject * 2).nullable(),
  subjectIn: id.nullable(), watched: z.array(id).max(L.watched * 2), onlyOne: z.boolean(), waitHours: z.number(),
  steps: z.array(z.object({
    number: z.number().nullable(), name, asks: z.enum(['all', 'one', 'nobody']), chosen: id.nullable(),
    people: z.array(z.object({ member: id.nullable(), seenAs: name }).strict()).max(L.people * 2),
  }).strict()).max(L.steps * 2),
  times: z.array(z.object({ from: z.string().max(40), until: z.string().max(40) }).strict()).max(L.times * 2),
  texts: z.array(z.string().max(L.body * 2)).max(L.texts * 2),
}).strict()
// Shown before a chase's やること is made: no record id yet. Only shown; the press names one.
const Shown = Plan.extend({ recordId: z.string().max(200) })
const Press = z.object({ plan: Plan, shownHash: z.string().max(200), pressId: z.string().max(200) }).strict()
const said = z.string().max(200).optional()
// Exactly what a PC may say it saw. More than it can name of whose turn it is: `unread`, never some of them.
const Seen = z.object({
  reading,
  subject: z.string().max(L.subject * 2),
  // Of a searched one: who the page says asked for it; null: it does not say.
  askedBy: name.nullable().optional(),
  standing: z.discriminatedUnion('is', [
    z.object({
      is: z.literal('waiting'),
      turn: z.discriminatedUnion('is', [
        z.object({
          is: z.literal('read'),
          now: z.array(z.object({ number: z.number().nullable(), step: name.nullable(), people: z.array(name).max(L.people * 2).nullable() }).strict()).max(L.steps * 2),
          route: z.array(z.object({ number: z.number(), step: name }).strict()).max(L.steps * 4).nullable(),
        }).strict(),
        z.object({ is: z.literal('unread') }).strict(),
      ]),
    }).strict(),
    z.object({ is: z.literal('done'), said }).strict(),
    z.object({ is: z.literal('cannot_go_on'), said }).strict(),
    z.object({ is: z.literal('not_found') }).strict(),
    z.object({ is: z.literal('unsure') }).strict(),
  ]),
}).strict()
const Look = z.object({ reading }).strict().nullable()
const Subject = z.object({ subject: z.string().max(L.subject * 2) }).strict()

type Refusal = Extract<ReturnType<typeof entrustedReminders.stop>, { ok: false }>
type Refused = Refusal['refused']
const KINDS: Partial<Record<Refused, Parameters<typeof refusal>[1]['kind']>> = { not_found: 'not-found', no_record: 'not-found', bad_plan: 'bad-request', bad_press: 'bad-request', bad_subject: 'bad-request', no_such_field: 'bad-request', cannot_check: 'unavailable' }
const answer = <T>(c: Context, r: { ok: true; value: T } | Refusal) =>
  answerNoStore(c, r.ok ? r : { ok: false, kind: KINDS[r.refused] ?? 'conflict', body: { error: r.say, code: `REMINDER_${r.refused.toUpperCase()}` } })

// Its own segment (not /entrusted-reminders/preview beside /entrusted-reminders/:id/…): keeps Hono's RegExpRouter (server.md).
entrustedRemindersRoute.post('/entrusted-reminders-preview', companyMember, body(Shown), async c => answer(c, await entrustedReminders.show(c.var.member, c.var.body)))
entrustedRemindersRoute.post('/entrusted-reminders', companyMember, body(Press), async c => {
  const { plan, ...press } = c.var.body
  return answer(c, await entrustedReminders.entrust(c.var.member, plan, press))
})
entrustedRemindersRoute.get('/entrusted-reminders', companyMember, c => answer(c, { ok: true, value: { reminders: entrustedReminders.listOwn(c.var.member) } }))
entrustedRemindersRoute.post('/entrusted-reminders/:id/subject', companyMember, body(Subject), c => answer(c, entrustedReminders.setSubject(c.var.member, c.req.param('id'), c.var.body.subject)))
entrustedRemindersRoute.post('/entrusted-reminders/:id/stop', companyMember, c => answer(c, entrustedReminders.stop(c.var.member, c.req.param('id'))))
entrustedRemindersRoute.post('/entrusted-reminders/:id/looks', companyMember, body(Look), c => answer(c, entrustedReminders.startLook(c.var.member, c.req.param('id'), c.var.body?.reading)))
entrustedRemindersRoute.post('/entrusted-reminders/:id/looks/:lookId/answer', companyMember, body(Seen), async c => answer(c, await entrustedReminders.answer(c.var.member, c.req.param('id'), c.req.param('lookId'), c.var.body)))
