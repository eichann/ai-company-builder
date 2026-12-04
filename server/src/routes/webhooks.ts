/**
 * Webhooks (`.claude/rules/webhooks.md`; shapes `shared/types/webhooks.ts`, the standard
 * `shared/core/outside-events.ts`; rules `services/webhooks.ts`).
 *
 * `webhookRoute`, mounted at /api/webhooks: `POST /:endpointId` — public (an outside service has no ACB session):
 * the endpoint's own secret signing the exact body is the proof; anything unsigned answers an empty 401. The id
 * (`wh_` + 256 random bits) is the whole address: the server finds its company from the endpoint's row. Its URL is registered outside, so it never changes. The body is read as text and handed on; nothing
 * here logs or keeps it.
 *
 * `webhookEndpointsRoute`, mounted at /api/companies/:companyId (owners and admins; members 403, non-members 404):
 *   GET  /webhook-endpoints[?eventId=|?before=][&pluginId=] endpoints + events (newest, one outside id, or a page; one connector's)
 *   POST /webhook-endpoints                  { pluginId } a new endpoint (its secret answered this once)
 *   POST /webhook-endpoints/:endpointId/secret { secretVersion }  a normal rotation (the old secret signs 24 h more)
 *   POST /webhook-endpoints/:endpointId/revoke { secretVersion }  an emergency (the old secret stops at once)
 *   PUT  /webhook-endpoints/:endpointId/enabled { enabled }  the endpoint's switch
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { services } from '../composition'
import { OUTSIDE_EVENT_MAX_BYTES } from '../../shared/core/outside-events'
import { ENDPOINT_ID_RE } from '../services/webhooks'
import type { Outcome } from '../services/outcome'
import { companyMember, serviceBody } from './guards'
import { publicRoute } from './guard-tags'
import { refusal } from './respond'

const { webhooks } = services

/**
 * What the address limit counts a failure under besides the address (app.ts, webhooks.md "The address limit"): the
 * endpoint id when the path holds one of its shape, so a shared sender's address is limited per endpoint for failures.
 */
export function webhookFailureScope(path: string): string | null {
  const id = path.slice(path.lastIndexOf('/') + 1)
  return ENDPOINT_ID_RE.test(id) ? id : null
}

export const webhookRoute = new Hono()

webhookRoute.post('/:endpointId',
  publicRoute('an outside service sends without an ACB session; the endpoint\'s own secret (HMAC of the timestamp and the exact body, within the declared window) is the proof — anything unsigned answers an empty 401'),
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
    const answer = await webhooks.receive(c.req.param('endpointId'), name => c.req.header(name), raw)
    if ('json' in answer) {
      if (answer.status !== 200 && answer.retryAfterSeconds !== undefined) c.header('Retry-After', String(answer.retryAfterSeconds))
      return c.json(answer.json, answer.status)
    }
    return c.body(null, answer.status)
  })

export const webhookEndpointsRoute = new Hono()

function answer<T>(c: Context, result: Outcome<T>) {
  c.header('Cache-Control', 'no-store')
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
}

webhookEndpointsRoute.get('/webhook-endpoints', companyMember, async (c) =>
  answer(c, await webhooks.list(c.var.member, { eventId: c.req.query('eventId'), before: c.req.query('before'), pluginId: c.req.query('pluginId') })))

webhookEndpointsRoute.post('/webhook-endpoints', companyMember, serviceBody, async (c) => answer(c, await webhooks.create(c.var.member, c.var.body)))

webhookEndpointsRoute.post('/webhook-endpoints/:endpointId/secret', companyMember, serviceBody, async (c) =>
  answer(c, await webhooks.rotateSecret(c.var.member, c.req.param('endpointId'), c.var.body)))

webhookEndpointsRoute.post('/webhook-endpoints/:endpointId/revoke', companyMember, serviceBody, async (c) =>
  answer(c, await webhooks.revokeSecret(c.var.member, c.req.param('endpointId'), c.var.body)))

webhookEndpointsRoute.put('/webhook-endpoints/:endpointId/enabled', companyMember, serviceBody, async (c) =>
  answer(c, await webhooks.setEnabled(c.var.member, c.req.param('endpointId'), c.var.body)))
