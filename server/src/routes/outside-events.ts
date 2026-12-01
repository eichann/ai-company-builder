/**
 * The outside intake (`.claude/rules/outside-events.md`; shapes `shared/types/outside-intake.ts`, the standard
 * `shared/core/outside-events.ts`; rules `services/outside-intake.ts`).
 *
 * `outsideEventsRoute`, mounted at /api/outside-events: `POST /:companyId/:intakeId` — public (an outside service
 * has no ACB session): the intake's own secret signing the exact body is the proof; anything unsigned answers an
 * empty 401. Its URL is registered outside, so it never changes. The body is read as text and handed on; nothing
 * here logs or keeps it.
 *
 * `outsideIntakesRoute`, mounted at /api/companies/:companyId (owners and admins; members 403, non-members 404):
 *   GET  /outside-intakes                               intakes + newest events
 *   POST /outside-intakes                  { pluginId } a new intake (its secret answered this once)
 *   POST /outside-intakes/:intakeId/secret              a new secret (answered this once; the old one stops)
 *   PUT  /outside-intakes/:intakeId/enabled { enabled }  the intake's switch
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { services } from '../composition'
import { OUTSIDE_EVENT_MAX_BYTES } from '../../shared/core/outside-events'
import type { Outcome } from '../services/outcome'
import { companyMember, serviceBody } from './guards'
import { publicRoute } from './guard-tags'
import { refusal } from './respond'

const { outsideIntake } = services

export const outsideEventsRoute = new Hono()

outsideEventsRoute.post('/:companyId/:intakeId',
  publicRoute('an outside service sends without an ACB session; the intake\'s own secret (HMAC of the timestamp and the exact body, within the declared window) is the proof — anything unsigned answers an empty 401'),
  bodyLimit({ maxSize: OUTSIDE_EVENT_MAX_BYTES, onError: c => c.body(null, 413) }),
  async (c) => {
    c.header('Cache-Control', 'no-store')
    // The exact bytes as text: strict UTF-8 with a BOM kept, so the HMAC over the text covers exactly the bytes sent
    // (bytes that are not UTF-8 could not have been signed as this standard says: the same empty 401).
    let raw: string
    try {
      raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await c.req.arrayBuffer())
    } catch {
      return c.body(null, 401)
    }
    // The company in the URL only picks where the intake is looked up; its secret decides the rest.
    // eslint-disable-next-line no-restricted-syntax
    const answer = await outsideIntake.receive(c.req.param('companyId'), c.req.param('intakeId'), name => c.req.header(name), raw)
    if ('json' in answer) {
      if (answer.status !== 200 && answer.retryAfterSeconds !== undefined) c.header('Retry-After', String(answer.retryAfterSeconds))
      return c.json(answer.json, answer.status)
    }
    return c.body(null, answer.status)
  })

export const outsideIntakesRoute = new Hono()

function answer<T>(c: Context, result: Outcome<T>) {
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
}

outsideIntakesRoute.get('/outside-intakes', companyMember, async (c) => answer(c, await outsideIntake.list(c.var.member)))

outsideIntakesRoute.post('/outside-intakes', companyMember, serviceBody, async (c) => answer(c, await outsideIntake.create(c.var.member, c.var.body)))

outsideIntakesRoute.post('/outside-intakes/:intakeId/secret', companyMember, async (c) =>
  answer(c, await outsideIntake.rotateSecret(c.var.member, c.req.param('intakeId'))))

outsideIntakesRoute.put('/outside-intakes/:intakeId/enabled', companyMember, serviceBody, async (c) =>
  answer(c, await outsideIntake.setEnabled(c.var.member, c.req.param('intakeId'), c.var.body)))
