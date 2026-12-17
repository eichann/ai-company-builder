import type { Context } from 'hono'
import type { Outcome, Refusal, RefusalKind } from '../services/outcome'

const STATUS = {
  /** No valid credential (a record token, records.md). */
  unauthorized: 401,
  'bad-request': 400,
  forbidden: 403,
  'not-found': 404,
  conflict: 409,
  gone: 410,
  /** Busy right now (a push still running); try again in a moment. */
  unavailable: 503,
  'too-large': 413,
  /** Over a per-member budget; the body's `retryAfterSeconds` becomes Retry-After. */
  'rate-limited': 429,
} as const satisfies Record<RefusalKind, number>

/** A service's refusal as the HTTP answer: its body, with the kind's status code. */
export function refusal(c: Context, r: Refusal) {
  if (r.kind === 'rate-limited' && typeof r.body.retryAfterSeconds === 'number') c.header('Retry-After', String(r.body.retryAfterSeconds))
  return c.json(r.body, STATUS[r.kind])
}

/** A service's outcome as the HTTP answer: `{ success: true, data }` with `status`, or its refusal. */
export function answer<T>(c: Context, result: Outcome<T>, status: 200 | 201 | 202 = 200) {
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value }, status)
}

/** `answer` with 200, never kept by a cache (`Cache-Control: no-store`, on the refusal too): what a member or the admin reads now. */
export function answerNoStore<T>(c: Context, result: Outcome<T>) {
  c.header('Cache-Control', 'no-store')
  return answer(c, result)
}
