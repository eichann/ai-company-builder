/**
 * The key broker relay's way out (.claude/rules/key-broker.md, K4): one HTTPS
 * request to a named host, with the address check done by the adapter after
 * DNS resolution and the connection made to the very address it checked (no
 * second lookup, so no DNS-rebinding window). Never follows redirects.
 *
 * The adapter (adapters/upstream-https.ts) never logs headers or bodies.
 */

export interface UpstreamRequest {
  /** The exact host name (from the key's destinations); TLS is verified against it. */
  host: string
  method: string
  /** Path and query, starting with '/'. */
  path: string
  /**
   * Header name (lower case) → value; already contains the real credential. Without a
   * `user-agent` the adapter adds ACB's (`ACB_USER_AGENT`); a caller's own is sent as is.
   */
  headers: Record<string, string>
  /**
   * The headers (names, any case) the caller put a key in — the service's own credential header, whatever its name
   * (a plugin's or a relay service's `header`); empty when the request carries none (a key in a form body is the
   * caller's to check). Staging's practice redirect refuses a request when any of these, or a usual credential
   * header, holds a value that is not a practice key (`practice-real-secret`): a real key never reaches the practice
   * copy, whichever header it travels in.
   */
  credentialHeaders: readonly string[]
  /** The request body, streamed; null for none. */
  body: AsyncIterable<Uint8Array> | null
  /** Hosts the company allowed to resolve to private addresses (explicit exception). */
  allowPrivateHosts: readonly string[]
  /** Aborts the connection (client gone, time limit). */
  signal: AbortSignal
  /** Until the response headers arrive. */
  headersTimeoutMs: number
  /**
   * Asked synchronously right before the request is created — after the host was resolved, with no await in between
   * (a caller's last check: outside-works.md "Reading around a work"). Non-null: nothing is sent, `stopped`.
   */
  beforeRequest?: () => string | null
}

export type UpstreamFailure =
  /** The host resolved to a private / internal address (and is not an allowed exception). */
  | 'private-address'
  | 'dns'
  | 'connect'
  | 'tls'
  | 'timeout'
  | 'aborted'
  /** Staging: the request carried a key that is not a practice key, to the practice copy (not sent). */
  | 'practice-real-secret'
  /** The caller's `beforeRequest` said no: not sent. */
  | 'stopped'

export interface UpstreamResponse {
  status: number
  /** Lower-case names; repeated headers appear more than once. */
  headers: Array<[string, string]>
  body: AsyncIterable<Uint8Array>
  /** The address actually connected to was private (allowed by the company's exception). */
  viaPrivateAddress: boolean
}

export interface UpstreamClient {
  send(request: UpstreamRequest): Promise<{ ok: true; response: UpstreamResponse } | { ok: false; reason: UpstreamFailure }>
}
