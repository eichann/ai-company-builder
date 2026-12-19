/**
 * A per-client-address request limit, in memory (webhooks.md "The address limit"). Mounted in app.ts in front of the
 * webhook intake, so it answers before the body is read, the endpoint looked up or a secret opened. It is an
 * operations guard only: the intake's own rules (signature, stops, per-endpoint and per-company caps) do not depend on
 * it.
 *
 * - The client address is the socket's peer, or — only when that peer is a trusted proxy (`TRUSTED_PROXIES`, default
 *   loopback) — the right-most `X-Forwarded-For` hop that is not itself a trusted proxy (a client can prepend anything
 *   to the header; only what the proxy appended is believed). IPv4 counts per address, IPv6 per /64 (one host
 *   usually holds a whole /64).
 * - Two token buckets: every request takes one from its address's `requests`, and one from `failures` — counted per
 *   address and `failureScope` (the webhook intake: the endpoint id, so one tenant's broken endpoint behind a sender's
 *   shared address does not use up another's) — that it gives back when it ends 2xx, 429 or 503 (signed, or refused
 *   for a reason not the sender's). A request still running holds its failure token, so a burst of slow requests is
 *   bounded too.
 * - At most `maxAddresses` keys are remembered per bucket kind (least recently seen dropped first), so the limiter
 *   cannot be used to fill memory; a dropped key starts again with a full bucket.
 * - Refused: 429, empty body, `Retry-After` in seconds. At most one log line a minute, with counts only (no address).
 *
 * Per process, reset on restart; it does not stop a flood from many addresses (the edge's job, later).
 */
import { BlockList, isIP } from 'net'
import type { MiddlewareHandler } from 'hono'
import { expandIpv6, isPrivateAddress } from './net-ranges'
import { logWarn, type LogLine } from './error-log'

export interface AddressLimitOptions {
  failuresPerMinute: number
  requestsPerMinute: number
  maxAddresses: number
  trustedProxies: readonly string[]
  /** What else a failure is counted under besides the address (null: the address alone). Must be short and bounded. */
  failureScope?: (path: string) => string | null
  now?: () => number
  log?: LogLine
}

type Kind = 'ipv4' | 'ipv6'

/** An IP address in one canonical spelling (zone dropped, IPv4-mapped IPv6 as IPv4), or null when it is not one. */
export function normalizeAddress(raw: string | undefined | null): { address: string; kind: Kind } | null {
  if (!raw) return null
  const text = raw.trim().split('%')[0]
  const family = isIP(text)
  if (family === 4) return { address: text, kind: 'ipv4' }
  if (family !== 6) return null
  const groups = expandIpv6(text)
  if (!groups) return null
  if (groups.slice(0, 5).every(g => g === 0) && groups[5] === 0xffff) {
    return { address: `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`, kind: 'ipv4' }
  }
  return { address: groups.map(g => g.toString(16)).join(':'), kind: 'ipv6' }
}

/** The trusted proxies as a list to check against; entries that are not an IP or CIDR are returned as `ignored`. */
export function trustedProxyList(entries: readonly string[]): { list: BlockList; ignored: string[] } {
  const list = new BlockList()
  const ignored: string[] = []
  for (const entry of entries) {
    const [addr, prefixText, extra] = entry.split('/')
    const a = normalizeAddress(addr)
    const max = a?.kind === 'ipv4' ? 32 : 128
    const prefix = prefixText === undefined ? max : Number(prefixText)
    if (!a || extra !== undefined || !Number.isInteger(prefix) || prefix < 1 || prefix > max || (prefixText !== undefined && prefixText.trim() === '')) {
      ignored.push(entry)
      continue
    }
    list.addSubnet(a.address, prefix, a.kind)
  }
  return { list, ignored }
}

const isTrusted = (list: BlockList, a: { address: string; kind: Kind }) => list.check(a.address, a.kind)

/**
 * The address a request is counted under: the peer's, unless the peer is a trusted proxy — then the right-most
 * `X-Forwarded-For` entry that is not a trusted proxy. An entry that is not an IP stops the walk (the hop to its right
 * is used), so garbage in the header cannot make a fresh key. null when the peer is unknown.
 */
export function clientAddress(peer: string | undefined, forwardedFor: string | undefined, trusted: BlockList): string | null {
  const p = normalizeAddress(peer)
  if (!p) return null
  if (!isTrusted(trusted, p)) return p.address
  let last = p
  const hops = (forwardedFor ?? '').split(',').map(s => s.trim()).filter(Boolean)
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = normalizeAddress(hops[i])
    if (!hop) break
    if (!isTrusted(trusted, hop)) return hop.address
    last = hop
  }
  return last.address
}

/**
 * The header sign-in's per-address limit reads (Better Auth `advanced.ipAddress.ipAddressHeaders`, lib/auth.ts): the
 * server's own answer of `clientAddress`, never what the client sent (audit #10). Better Auth alone read
 * `X-Forwarded-For` whoever sent it — a client reaching the server without the proxy could name a fresh address for
 * each attempt — and, for a chain of two hops or more (an edge in front of Caddy), counted everyone under one key, so
 * ten wrong passwords anywhere locked every sign-in out.
 */
export const CLIENT_ADDRESS_HEADER = 'x-acb-client-address'

/** `req` with CLIENT_ADDRESS_HEADER set to the client's address (or removed when it is unknown); any value sent is dropped. */
export function withClientAddress(req: Request, peer: string | undefined, trusted: BlockList): Request {
  const headers = new Headers(req.headers)
  headers.delete(CLIENT_ADDRESS_HEADER)
  const address = clientAddress(peer, req.headers.get('x-forwarded-for') ?? undefined, trusted)
  if (address !== null) headers.set(CLIENT_ADDRESS_HEADER, address)
  return new Request(req, { headers })
}

/** The key an address is counted under: IPv4 itself, IPv6 its /64. */
export function addressKey(address: string): string {
  const a = normalizeAddress(address)
  if (!a) return 'unknown'
  if (a.kind === 'ipv4') return a.address
  return `${a.address.split(':').slice(0, 4).join(':')}::/64`
}

interface Bucket { tokens: number; at: number }

/** One token bucket per key, at most `maxKeys` keys (a Map kept in least-recently-seen order). */
class BucketStore {
  private readonly buckets = new Map<string, Bucket>()
  private readonly rate: number

  constructor(private readonly perMinute: number, private readonly maxKeys: number) {
    this.rate = perMinute / 60_000
  }

  get size(): number { return this.buckets.size }
  has(key: string): boolean { return this.buckets.has(key) }

  /** The key's bucket, refilled to `now` and made the most recently seen (a new key starts full). */
  touch(key: string, now: number): Bucket {
    let b = this.buckets.get(key)
    if (b) {
      this.buckets.delete(key)
      b.tokens = Math.min(this.perMinute, b.tokens + Math.max(0, now - b.at) * this.rate)
      b.at = now
    } else {
      b = { tokens: this.perMinute, at: now }
      while (this.buckets.size >= this.maxKeys) {
        const oldest = this.buckets.keys().next().value
        if (oldest === undefined) break
        this.buckets.delete(oldest)
      }
    }
    this.buckets.set(key, b)
    return b
  }

  /** Milliseconds until the bucket holds one token. */
  waitMs(b: Bucket): number { return b.tokens >= 1 ? 0 : (1 - b.tokens) / this.rate }

  giveBack(key: string): void {
    const b = this.buckets.get(key)
    if (b) b.tokens = Math.min(this.perMinute, b.tokens + 1)
  }
}

/**
 * The two limits: `requests` per address key, `failures` per failure key (the address key and, for the webhook
 * intake, the endpoint id: one tenant's broken endpoint behind a shared sender's address does not use up another's).
 * Each store keeps at most `maxKeys` keys.
 */
export class AddressBuckets {
  private readonly requests: BucketStore
  private readonly failures: BucketStore

  constructor(opts: { failuresPerMinute: number; requestsPerMinute: number; maxKeys: number }) {
    this.requests = new BucketStore(opts.requestsPerMinute, opts.maxKeys)
    this.failures = new BucketStore(opts.failuresPerMinute, opts.maxKeys)
  }

  get size(): number { return this.requests.size }
  get failureKeys(): number { return this.failures.size }
  has(key: string): boolean { return this.requests.has(key) }

  /** Take one request token and one failure token, or say how many seconds until both could be taken. */
  take(key: string, now: number, failureKey: string = key): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const r = this.requests.touch(key, now)
    const f = this.failures.touch(failureKey, now)
    if (r.tokens >= 1 && f.tokens >= 1) {
      r.tokens -= 1
      f.tokens -= 1
      return { ok: true }
    }
    const ms = Math.max(this.requests.waitMs(r), this.failures.waitMs(f))
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(ms / 1000)) }
  }

  /** Give the failure token back (the request ended well). Nothing when the key was dropped meanwhile. */
  giveBackFailure(failureKey: string): void {
    this.failures.giveBack(failureKey)
  }
}

/** Statuses that give the failure token back: delivered, or refused for a reason that is not the sender's fault. */
const notAFailure = (status: number) => (status >= 200 && status < 300) || status === 429 || status === 503

const LOG_EVERY_MS = 60_000

/** The middleware. The peer comes from @hono/node-server's `incoming` socket; without one, every request is `unknown`. */
export function addressLimit(opts: AddressLimitOptions): MiddlewareHandler {
  const now = opts.now ?? Date.now
  const log = opts.log ?? logWarn
  const { list, ignored } = trustedProxyList(opts.trustedProxies)
  if (ignored.length > 0) log('address-limit', 'TRUSTED_PROXIES entries ignored (not an IP or CIDR)', { count: ignored.length })
  const buckets = new AddressBuckets({ failuresPerMinute: opts.failuresPerMinute, requestsPerMinute: opts.requestsPerMinute, maxKeys: opts.maxAddresses })
  let refused = 0
  let warnedUntrustedPeer = false
  let lastLogAt = -Infinity

  return async (c, next) => {
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
    const address = clientAddress(env?.incoming?.socket?.remoteAddress, c.req.header('x-forwarded-for'), list)
    const key = address === null ? 'unknown' : addressKey(address)
    const scope = opts.failureScope?.(c.req.path) ?? null
    const failureKey = scope === null ? key : `${key} ${scope}`
    const peer = normalizeAddress(env?.incoming?.socket?.remoteAddress)
    if (!warnedUntrustedPeer && peer && !isTrusted(list, peer) && isPrivateAddress(peer.address) && c.req.header('x-forwarded-for') !== undefined) {
      // A private peer that is not trusted yet sends X-Forwarded-For: most likely the proxy, outside TRUSTED_PROXIES —
      // then every client shares its one budget. Once per process, no address.
      warnedUntrustedPeer = true
      log('address-limit', 'a private peer sent X-Forwarded-For but is not in TRUSTED_PROXIES; clients behind it share one limit')
    }
    const t = now()
    const taken = buckets.take(key, t, failureKey)
    if (!taken.ok) {
      refused++
      if (t - lastLogAt >= LOG_EVERY_MS) {
        log('address-limit', 'webhook requests refused since the last line', { refused })
        refused = 0
        lastLogAt = t
      }
      c.header('Retry-After', String(taken.retryAfterSeconds))
      c.header('Cache-Control', 'no-store')
      return c.body(null, 429)
    }
    await next()
    if (notAFailure(c.res.status)) buckets.giveBackFailure(failureKey)
  }
}
