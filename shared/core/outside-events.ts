/**
 * ACB's standard for an outside service telling ACB that something happened (`.claude/rules/webhooks.md`): the
 * envelope a counterpart sends to `POST /api/webhooks/:endpointId` (and, later, answers a poll with), and the
 * signature. One copy for the server, the admin console and tests; pure (no crypto here: the server's adapter computes
 * the HMAC of `outsideSignedContent`).
 *
 * The wire signature is **Standard Webhooks** (owner decision 2026-12-01, after Codex's review): headers `webhook-id`,
 * `webhook-timestamp` (Unix seconds of signing, renewed on every attempt), `webhook-signature` (space-separated
 * `v1,<base64 HMAC-SHA256>` — several while a secret is being rotated); signed content `<id>.<timestamp>.<exact body>`;
 * the secret `whsec_<base64>`, whose decoded bytes are the HMAC key. The business envelope is ACB's:
 *
 * ```json
 * { "id": "evt_1", "version": 1, "type": "mail_arrived", "occurred_at": "2026-12-01T09:00:00Z", "data": { "thread_ref": "T-123" } }
 * ```
 *
 * `webhook-id` must equal the envelope's `id`: one id per event, whichever way it comes (a webhook or a poll), and a
 * repaired event re-sent keeps it. Which types and fields a service sends is its connector's declaration (`events`,
 * each field typed: `EVENT_FIELD_KINDS`). A released counterpart reads this, so it only grows.
 */
import { EXTERNAL_ID_RE, type EventFieldKind, type PluginEvent, type PluginManifest } from './plugin-declaration'
import { settingDurationMinutes } from './plugin-settings'

/** The body is pointers, never content: anything bigger is not an event. */
export const OUTSIDE_EVENT_MAX_BYTES = 64 * 1024
/** The outside's own id of the event: the same event always carries the same id (it is how a second delivery is dropped). */
export const OUTSIDE_EVENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
/** The envelope versions this build reads. */
export const OUTSIDE_EVENT_VERSIONS: readonly number[] = [1]
/** A signed event of this type is a test: kept and shown, never routed to any work, needs no declaration. */
export const OUTSIDE_TEST_EVENT_TYPE = 'acb.test'
/** The longest value an `id` or `code` field may carry. */
export const OUTSIDE_FIELD_TEXT_MAX = 128
export const WEBHOOK_SECRET_PREFIX = 'whsec_'
/** At most this many signatures in one header are looked at (a rotation needs two). */
export const WEBHOOK_SIGNATURES_MAX = 5
const SIGNATURE_RE = /^v1,[A-Za-z0-9+/]{43}=$/
const TIMESTAMP_RE = /^\d{1,12}$/
const OCCURRED_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/

/** The answers a counterpart reads (fixed codes; a 401 has no body at all). */
export const OUTSIDE_EVENT_ERRORS = ['BAD_ENVELOPE', 'UNSUPPORTED_VERSION', 'OVER_LIMIT', 'STOPPED'] as const
/**
 * An event's type: a plain name. A well-formed envelope of a type the declaration does not name is accepted and not
 * used (owner decision 2026-12-01: 200 `ignored`, counted by its name only, never kept).
 */
export const OUTSIDE_EVENT_TYPE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
export type OutsideEventError = typeof OUTSIDE_EVENT_ERRORS[number]

/** A declared field's value as kept. */
export type OutsideFieldValue = string | number | boolean | null

/** How one declared field is read (from the connector's declaration). */
export interface OutsideFieldRule { kind: EventFieldKind; values?: readonly string[]; required: boolean }

export interface OutsideEvent {
  externalId: string
  version: number
  type: string
  /** ISO 8601 UTC (normalized). Only for ordering: never for the signature's window. */
  occurredAt: string
  /** The declared fields that came, each of its declared shape; nothing else. */
  fields: Record<string, OutsideFieldValue>
  /** A signed test (`OUTSIDE_TEST_EVENT_TYPE`): never routed. */
  test: boolean
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** The exact text the signature covers: the id, the timestamp and the body as received, joined by dots. */
export function outsideSignedContent(id: string, timestamp: string, body: string): string {
  return `${id}.${timestamp}.${body}`
}

/**
 * The `v1` signatures of a `webhook-signature` header (each the base64 of a SHA-256 HMAC), at most
 * `WEBHOOK_SIGNATURES_MAX`; entries of another version are skipped. Null when the header is missing or holds none.
 */
export function webhookSignatures(header: string | undefined): string[] | null {
  if (typeof header !== 'string' || header.length > 1000) return null
  const found = header.split(' ').filter(s => SIGNATURE_RE.test(s)).slice(0, WEBHOOK_SIGNATURES_MAX).map(s => s.slice(3))
  return found.length > 0 ? found : null
}

/** The `webhook-id` and `webhook-timestamp` headers have their shape. */
export function webhookHeadersOk(id: string | undefined, timestamp: string | undefined): boolean {
  return typeof id === 'string' && OUTSIDE_EVENT_ID_RE.test(id) && typeof timestamp === 'string' && TIMESTAMP_RE.test(timestamp)
}

/** The HMAC key of a `whsec_` secret (base64 of the random bytes), or null when it is not one. */
export function webhookSecretKey(secret: string): string | null {
  if (!secret.startsWith(WEBHOOK_SECRET_PREFIX)) return null
  const key = secret.slice(WEBHOOK_SECRET_PREFIX.length)
  return /^[A-Za-z0-9+/]{24,88}={0,2}$/.test(key) ? key : null
}

/**
 * The declared window in seconds (`max_age`, e.g. `5m`; the declaration allows up to 60 minutes), or null when it is
 * not one: an endpoint with no readable window accepts nothing.
 */
export function outsideWindowSeconds(maxAge: string): number | null {
  const minutes = settingDurationMinutes(maxAge)
  return minutes === null || minutes <= 0 || minutes > 60 ? null : minutes * 60
}

/** The signing time is within the window of now, on either side (a clock ahead or behind by more is refused). */
export function outsideTimestampFresh(timestamp: string, nowMs: number, windowSeconds: number): boolean {
  if (!TIMESTAMP_RE.test(timestamp)) return false
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= windowSeconds
}

/** One value against its field's rule; undefined when it does not fit. */
function fieldValue(v: unknown, rule: OutsideFieldRule): OutsideFieldValue | undefined {
  if (v === null) return rule.required ? undefined : null
  switch (rule.kind) {
    case 'id': return typeof v === 'string' && EXTERNAL_ID_RE.test(v) ? v : undefined
    case 'code': return typeof v === 'string' && (rule.values ?? []).includes(v) ? v : undefined
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? v : undefined
    case 'boolean': return typeof v === 'boolean' ? v : undefined
    case 'date': return typeof v === 'string' && DATE_RE.test(v) && Number.isFinite(Date.parse(v)) ? v : undefined
  }
}

/**
 * Read an envelope against the connector's declared events (event name → field name → rule). The test type needs no
 * declaration and keeps nothing of `data`. A version this build does not read is `UNSUPPORTED_VERSION`; a type not
 * declared `UNKNOWN_EVENT_TYPE` (the endpoint accepts it and uses nothing of it: `ignored`); any other problem — no or a bad id, time or version, `data` not an object, a declared
 * field of the wrong shape, a required field missing or null — `BAD_ENVELOPE`. Fields not declared, and keys beside
 * the five, are dropped without a word (a counterpart may add some).
 */
export function readOutsideEnvelope(raw: unknown, declared: Readonly<Record<string, Readonly<Record<string, OutsideFieldRule>>>>):
  { ok: true; event: OutsideEvent } | { ok: false; error: 'BAD_ENVELOPE' | 'UNKNOWN_EVENT_TYPE' | 'UNSUPPORTED_VERSION' } {
  const bad = { ok: false as const, error: 'BAD_ENVELOPE' as const }
  if (!isObj(raw)) return bad
  const { id, version, type, occurred_at: occurred, data } = raw
  if (typeof id !== 'string' || !OUTSIDE_EVENT_ID_RE.test(id)) return bad
  if (typeof version !== 'number' || !Number.isInteger(version)) return bad
  if (!OUTSIDE_EVENT_VERSIONS.includes(version)) return { ok: false, error: 'UNSUPPORTED_VERSION' }
  if (typeof type !== 'string' || !OUTSIDE_EVENT_TYPE_RE.test(type)) return bad
  if (typeof occurred !== 'string' || !OCCURRED_RE.test(occurred)) return bad
  const ms = Date.parse(occurred)
  if (!Number.isFinite(ms)) return bad
  if (data !== undefined && !isObj(data)) return bad
  const base = { externalId: id, version, type, occurredAt: new Date(ms).toISOString() }
  if (type === OUTSIDE_TEST_EVENT_TYPE) return { ok: true, event: { ...base, fields: {}, test: true } }
  if (!own(declared, type)) return { ok: false, error: 'UNKNOWN_EVENT_TYPE' }
  const fields: Record<string, OutsideFieldValue> = {}
  for (const [name, rule] of Object.entries(declared[type])) {
    if (!data || !own(data, name)) {
      if (rule.required) return bad
      continue
    }
    const value = fieldValue(data[name], rule)
    if (value === undefined) return bad
    fields[name] = value
  }
  return { ok: true, event: { ...base, fields, test: false } }
}

/**
 * Each declared event's field rules (a connector's `events`), or null when a field lacks its shape: then nothing is
 * taken, by a webhook or a poll (no free text).
 */
export function outsideFieldRules(events: Readonly<Record<string, PluginEvent>> | undefined): Record<string, Record<string, OutsideFieldRule>> | null {
  const out: Record<string, Record<string, OutsideFieldRule>> = {}
  for (const [type, event] of Object.entries(events ?? {})) {
    out[type] = {}
    for (const [name, f] of Object.entries(event.fields)) {
      if (!f.kind) return null
      out[type][name] = { kind: f.kind, ...(f.values ? { values: f.values } : {}), required: f.required === true }
    }
  }
  return out
}

/**
 * Whether a connector's declaration lets ACB take its events at a webhook endpoint (webhooks.md): it signs with Standard
 * Webhooks within a readable window, and every event field declares its shape. The one rule for the endpoint's
 * `WEBHOOK_NOT_POSSIBLE` and for the admin's answer whether to offer one (`PluginPackageView.intake.webhook`).
 */
export function outsideWebhookPossible(m: Pick<PluginManifest, 'calling' | 'events'>): boolean {
  const signature = m.calling?.signature
  return !!signature && signature.scheme === 'standard_webhooks' && outsideWindowSeconds(signature.maxAge) !== null && outsideFieldRules(m.events) !== null
}
