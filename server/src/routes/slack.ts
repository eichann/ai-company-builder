/**
 * Slack's event receiver (stage 3 A2, `.claude/rules/slack-connector.md`),
 * to be mounted at /api/slack by A3:
 *
 *   POST /events/:companyId   public: no ACB session — Slack's signature with the
 *                             company's own signing secret is the proof
 *
 * The URL is fixed: each company registers `<PUBLIC_URL>/api/slack/events/<id>`
 * in its Slack app, so it must never change. The body is read as text (the
 * signature covers the exact bytes) and handed to services/slack-events.ts;
 * nothing here logs or stores it. The answer is empty, Slack's URL check's
 * challenge, or a bare status.
 *
 * A factory, not a module-level app: the service is created in the
 * composition (A3), which then mounts `createSlackRoute(services.slackEvents)`.
 */
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { SLACK_EVENT_MAX_BYTES, type SlackEvents } from '../services/slack-events'
import { publicRoute } from './guard-tags'

/** The Slack events' per-address request budget: high enough never to hold a company's events behind another's. */
export const SLACK_EVENTS_REQUESTS_PER_MINUTE = 1_000_000

/** What the Slack events' address limit counts a failure under besides the address: the company in the URL (bounded). */
export function slackEventsFailureScope(path: string): string | null {
  const id = path.match(/^\/api\/slack\/events\/([A-Za-z0-9_-]{1,64})$/)?.[1]
  return id ?? null
}

/**
 * The body is read only up to SLACK_EVENT_MAX_BYTES, whether or not it says its length (a chunked body has none):
 * reading it whole first let anyone fill the server's memory (audit #10).
 */
const eventBodyLimit = bodyLimit({ maxSize: SLACK_EVENT_MAX_BYTES, onError: c => c.body(null, 413) })

export function createSlackRoute(events: Pick<SlackEvents, 'receive'>): Hono {
  const route = new Hono()
  route.post('/events/:companyId', publicRoute('Slack signs the exact body with the company\'s own signing secret'), eventBodyLimit, async (c) => {
    c.header('Cache-Control', 'no-store')
    const declared = Number(c.req.header('content-length') ?? '0')
    if (declared > SLACK_EVENT_MAX_BYTES) return c.body(null, 413)
    const raw = await c.req.text()
    // The company in the URL only picks which signing secret checks the signature; unsigned → empty 401.
    // eslint-disable-next-line no-restricted-syntax -- 理由: Slack calls with no member; the URL's company only picks the signing secret 期限: 2027-03-19 承認: 未
    const answer = await events.receive(c.req.param('companyId'), {
      timestamp: c.req.header('x-slack-request-timestamp'),
      signature: c.req.header('x-slack-signature'),
    }, raw)
    if (answer.status === 200 && 'json' in answer && answer.json) return c.json(answer.json, 200)
    if (answer.status === 503) c.header('Retry-After', String(answer.retryAfterSeconds))
    return c.body(null, answer.status)
  })
  return route
}
