/**
 * ACB's standard for an outside service telling ACB that something happened (`.claude/rules/outside-events.md`):
 * the envelope a counterpart sends to `POST /api/outside-events/:companyId/:intakeId` and the text its signature
 * covers. One copy for the server, the admin console and tests; pure (no crypto here: the server's HMAC adapter
 * signs `outsideSignedText`).
 *
 * The service conforms (owner, 2026-11-05 / 2026-12-01): which event types and fields a service sends is its
 * connector's declaration (`events`, `signature`); the envelope's shape and the signature scheme are ACB's and do
 * not bend per service. A released counterpart reads these, so they only grow.
 *
 * ```json
 * { "id": "evt_1", "type": "mail_arrived", "occurred_at": "2026-12-01T09:00:00Z", "data": { "thread_ref": "T-123" } }
 * ```
 *
 * Scheme `hmac_sha256_ts_body`: the timestamp header holds Unix seconds (signing time, renewed on every attempt);
 * the signature header holds `sha256=` + lower-case hex HMAC-SHA256(secret, `<timestamp>.<exact body>`); both
 * header names and the window (`max_age`) come from the declaration.
 */
import { settingDurationMinutes } from './plugin-settings'

/** The body is pointers, never content: anything bigger is not an event. */
export const OUTSIDE_EVENT_MAX_BYTES = 64 * 1024
/** The outside's own id of the event: the same event always carries the same id (it is how a second delivery is dropped). */
export const OUTSIDE_EVENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
/** The longest text value a declared field may carry (pointers and short codes). */
export const OUTSIDE_FIELD_TEXT_MAX = 256
export const OUTSIDE_SIGNATURE_PREFIX = 'sha256='
const SIGNATURE_RE = /^sha256=[0-9a-f]{64}$/
const TIMESTAMP_RE = /^\d{1,12}$/
const OCCURRED_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

/** The answers a counterpart reads (fixed codes; a 401 has no body at all). */
export const OUTSIDE_EVENT_ERRORS = ['BAD_ENVELOPE', 'UNKNOWN_EVENT_TYPE', 'OVER_LIMIT', 'STOPPED'] as const
export type OutsideEventError = typeof OUTSIDE_EVENT_ERRORS[number]

/** A declared field's value as kept: a short text, a number, a truth value or null. */
export type OutsideFieldValue = string | number | boolean | null

export interface OutsideEvent {
  externalId: string
  type: string
  /** ISO 8601 UTC (normalized). Only for ordering: never for the signature's window. */
  occurredAt: string
  /** The declared fields that came, nothing else. */
  fields: Record<string, OutsideFieldValue>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** The exact text the signature covers: the timestamp header's value, a dot, the body as received. */
export function outsideSignedText(timestamp: string, body: string): string {
  return `${timestamp}.${body}`
}

/** The header values have the scheme's shape (before any HMAC is computed). */
export function outsideSignatureHeadersOk(timestamp: string | undefined, signature: string | undefined): boolean {
  return typeof timestamp === 'string' && TIMESTAMP_RE.test(timestamp) && typeof signature === 'string' && SIGNATURE_RE.test(signature)
}

/**
 * The declared window in seconds (`max_age`, e.g. `5m`; the declaration allows up to 60 minutes), or null when it is
 * not one: an intake with no readable window accepts nothing.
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

/**
 * Read an envelope against the connector's declared events (`declared`: event name → its field names). A type not
 * declared is `UNKNOWN_EVENT_TYPE`; any other shape problem — no id, a bad id or time, `data` not an object, a
 * declared field holding something other than a short text, a number, a truth value or null — is `BAD_ENVELOPE`.
 * Fields not declared, and keys beside the four, are dropped without a word (a counterpart may add some).
 */
export function readOutsideEnvelope(raw: unknown, declared: Readonly<Record<string, readonly string[]>>):
  { ok: true; event: OutsideEvent } | { ok: false; error: 'BAD_ENVELOPE' | 'UNKNOWN_EVENT_TYPE' } {
  const bad = { ok: false as const, error: 'BAD_ENVELOPE' as const }
  if (!isObj(raw)) return bad
  const { id, type, occurred_at: occurred, data } = raw
  if (typeof id !== 'string' || !OUTSIDE_EVENT_ID_RE.test(id)) return bad
  if (typeof type !== 'string' || type.length === 0 || type.length > 64) return bad
  if (typeof occurred !== 'string' || !OCCURRED_RE.test(occurred)) return bad
  const ms = Date.parse(occurred)
  if (!Number.isFinite(ms)) return bad
  if (data !== undefined && !isObj(data)) return bad
  if (!own(declared, type)) return { ok: false, error: 'UNKNOWN_EVENT_TYPE' }
  const fields: Record<string, OutsideFieldValue> = {}
  for (const name of declared[type]) {
    if (!data || !own(data, name)) continue
    const v = data[name]
    if (v === null || typeof v === 'boolean') fields[name] = v
    else if (typeof v === 'number' && Number.isFinite(v)) fields[name] = v
    else if (typeof v === 'string' && v.length <= OUTSIDE_FIELD_TEXT_MAX) fields[name] = v
    else return bad
  }
  return { ok: true, event: { externalId: id, type, occurredAt: new Date(ms).toISOString(), fields } }
}
