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
// Sizes only: whether it can be entrusted, and why not, is the service's (it says so in the member's words).
const Plan = z.object({
  title: z.string().max(L.title * 2), recordId: id, subject: z.string().max(L.subject * 2).nullable(),
  recipients: z.array(id).max(L.recipients * 2), basis: z.array(id).max(L.basis * 2),
  rounds: z.array(z.object({ from: z.string().max(40), until: z.string().max(40), body: z.string().max(L.body * 2) }).strict()).max(L.rounds * 2),
}).strict()
const Press = z.object({ plan: Plan, shownHash: z.string().max(200), pressId: z.string().max(200) }).strict()
const Subject = z.object({ subject: z.string().max(L.subject * 2) }).strict()

type Refusal = Extract<ReturnType<typeof entrustedReminders.stop>, { ok: false }>
type Refused = Refusal['refused']
const KINDS: Partial<Record<Refused, Parameters<typeof refusal>[1]['kind']>> = { not_found: 'not-found', no_record: 'not-found', bad_plan: 'bad-request', bad_press: 'bad-request', bad_subject: 'bad-request', no_such_field: 'bad-request', cannot_check: 'unavailable' }
const answer = <T>(c: Context, r: { ok: true; value: T } | Refusal) =>
  answerNoStore(c, r.ok ? r : { ok: false, kind: KINDS[r.refused] ?? 'conflict', body: { error: r.say, code: `REMINDER_${r.refused.toUpperCase()}` } })

// Its own segment (not /entrusted-reminders/preview beside /entrusted-reminders/:id/…): keeps Hono's RegExpRouter (server.md).
entrustedRemindersRoute.post('/entrusted-reminders-preview', companyMember, body(Plan), async c => answer(c, await entrustedReminders.show(c.var.member, c.var.body)))
entrustedRemindersRoute.post('/entrusted-reminders', companyMember, body(Press), async c => {
  const { plan, ...press } = c.var.body
  return answer(c, await entrustedReminders.entrust(c.var.member, plan, press))
})
entrustedRemindersRoute.get('/entrusted-reminders', companyMember, c => answer(c, { ok: true, value: { reminders: entrustedReminders.listOwn(c.var.member) } }))
entrustedRemindersRoute.post('/entrusted-reminders/:id/subject', companyMember, body(Subject), c => answer(c, entrustedReminders.setSubject(c.var.member, c.req.param('id'), c.var.body.subject)))
entrustedRemindersRoute.post('/entrusted-reminders/:id/stop', companyMember, c => answer(c, entrustedReminders.stop(c.var.member, c.req.param('id'))))
