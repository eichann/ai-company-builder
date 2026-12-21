/**
 * What a service answers: a value, or a refusal the route turns into an HTTP
 * answer (routes/respond.ts maps the kind to the status code). The body is
 * the API's JSON error body, exactly as clients receive it.
 */
export type RefusalKind = 'unauthorized' | 'bad-request' | 'forbidden' | 'not-found' | 'conflict' | 'gone' | 'unavailable' | 'too-large' | 'rate-limited'

export interface Refusal {
  ok: false
  kind: RefusalKind
  body: { error: string } & Record<string, unknown>
  /**
   * What already happened outside although the caller is refused the answer (second authorization review #3: access
   * lost while a write was sent). Never part of the body: an execution run's key keeps it (`ai-runs.ts` `keyed`), so a
   * write is never sent twice, and the approval is settled. Absent = nothing happened.
   */
  effect?: { state: 'done' | 'unknown'; ref: { kind: string; id: string } }
}

export type Outcome<T> = { ok: true; value: T } | Refusal

export function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

export function refuse(kind: RefusalKind, error: string, extra: Record<string, unknown> = {}): Refusal {
  return { ok: false, kind, body: { error, ...extra } }
}

/**
 * Something a caller must hold, or keep, in the same transaction as a write (a 業務の関数's confirmed answer:
 * services/operations/door.ts): run synchronously after the write, inside it, with what was written (`target`: the
 * record or the approval request). A refusal rolls the write back and is the answer; a throw rolls it back too.
 */
export type InWrite = (target: string) => Refusal | null

/** Thrown inside a transaction to roll it back with the refusal an `InWrite` gave. */
export class InWriteRefused extends Error {
  constructor(readonly refusal: Refusal) { super('refused inside the write') }
}
