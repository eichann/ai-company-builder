/**
 * The id of the request the code runs for, carried across awaits (AsyncLocalStorage). Set by the request log's
 * middleware (lib/request-log.ts), read by the safe logger (lib/error-log.ts) so a line names the request it came
 * from — the same id as the request line and the X-Request-Id header. Its own module so the logger and the request
 * log do not import each other.
 */
import { AsyncLocalStorage } from 'async_hooks'

const requestIds = new AsyncLocalStorage<string>()

/** Run `fn` as the request `id` (the request log's middleware). */
export function runAsRequest<T>(id: string, fn: () => T): T {
  return requestIds.run(id, fn)
}

/** The id of the request this code runs for (also after awaits and setImmediate), if any. */
export function currentRequestId(): string | undefined {
  return requestIds.getStore()
}
