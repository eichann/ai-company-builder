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
 * - Two token buckets per address: every request takes one from `requests`, and one from `failures` that it gives back
 *   when it ends 2xx, 429 or 503 (signed, or refused for a reason not the sender's). A request still running holds its
 *   failure token, so a burst of slow requests is bounded too.
 * - At most `maxAddresses` addresses are remembered (least recently seen dropped first), so the limiter cannot be
 *   used to fill memory; a dropped address starts again with full buckets.
 * - Refused: 429, empty body, `Retry-After` in seconds. At most one log line a minute, with counts only (no address).
 *
 * Per process, reset on restart; it does not stop a flood from many addresses (the edge's job, later).
 */
import { BlockList, isIP } from 'net'
import type { MiddlewareHandler } from 'hono'
import { expandIpv6 } from './net-ranges'

export interface AddressLimitOptions {
  failuresPerMinute: number
  requestsPerMinute: number
  maxAddresses: number
  trustedProxies: readonly string[]
  now?: () => number
  log?: (line: string) => void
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
    if (!a || extra !== undefined || !Number.isInteger(prefix) || prefix < 0 || prefix > max || (prefixText !== undefined && prefixText.trim() === '')) {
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

/** The key an address is counted under: IPv4 itself, IPv6 its /64. */
export function addressKey(address: string): string {
  const a = normalizeAddress(address)
  if (!a) return 'unknown'
  if (a.kind === 'ipv4') return a.address
  return `${a.address.split(':').slice(0, 4).join(':')}::/64`
}

interface Bucket { tokens: number; at: number }
interface Entry { requests: Bucket; failures: Bucket }

/** Token buckets per key, at most `maxKeys` keys (a Map kept in least-recently-seen order). */
export class AddressBuckets {
  private readonly entries = new Map<string, Entry>()
  private readonly requestRate: number
  private readonly failureRate: number

  constructor(private readonly opts: { failuresPerMinute: number; requestsPerMinute: number; maxKeys: number }) {
    this.requestRate = opts.requestsPerMinute / 60_000
    this.failureRate = opts.failuresPerMinute / 60_000
  }

  get size(): number { return this.entries.size }
  has(key: string): boolean { return this.entries.has(key) }

  private refill(b: Bucket, rate: number, capacity: number, now: number) {
    b.tokens = Math.min(capacity, b.tokens + Math.max(0, now - b.at) * rate)
    b.at = now
  }

  /** Take one request and one failure token, or say how many seconds until both could be taken. */
  take(key: string, now: number): { ok: true } | { ok: false; retryAfterSeconds: number } {
    let entry = this.entries.get(key)
    if (entry) {
      this.entries.delete(key)
    } else {
      entry = {
        requests: { tokens: this.opts.requestsPerMinute, at: now },
        failures: { tokens: this.opts.failuresPerMinute, at: now },
      }
      while (this.entries.size >= this.opts.maxKeys) {
        const oldest = this.entries.keys().next().value
        if (oldest === undefined) break
        this.entries.delete(oldest)
      }
    }
    this.entries.set(key, entry)
    this.refill(entry.requests, this.requestRate, this.opts.requestsPerMinute, now)
    this.refill(entry.failures, this.failureRate, this.opts.failuresPerMinute, now)
    if (entry.requests.tokens >= 1 && entry.failures.tokens >= 1) {
      entry.requests.tokens -= 1
      entry.failures.tokens -= 1
      return { ok: true }
    }
    const wait = (b: Bucket, rate: number) => (b.tokens >= 1 ? 0 : (1 - b.tokens) / rate)
    const ms = Math.max(wait(entry.requests, this.requestRate), wait(entry.failures, this.failureRate))
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(ms / 1000)) }
  }

  /** Give the failure token back (the request ended well). Nothing when the key was dropped meanwhile. */
  giveBackFailure(key: string): void {
    const entry = this.entries.get(key)
    if (entry) entry.failures.tokens = Math.min(this.opts.failuresPerMinute, entry.failures.tokens + 1)
  }
}

/** Statuses that give the failure token back: delivered, or refused for a reason that is not the sender's fault. */
const notAFailure = (status: number) => (status >= 200 && status < 300) || status === 429 || status === 503

const LOG_EVERY_MS = 60_000

/** The middleware. The peer comes from @hono/node-server's `incoming` socket; without one, every request is `unknown`. */
export function addressLimit(opts: AddressLimitOptions): MiddlewareHandler {
  const now = opts.now ?? Date.now
  const log = opts.log ?? ((line: string) => console.warn(line))
  const { list, ignored } = trustedProxyList(opts.trustedProxies)
  if (ignored.length > 0) log(`Address limit: TRUSTED_PROXIES entries ignored (not an IP or CIDR): ${ignored.length}`)
  const buckets = new AddressBuckets({ failuresPerMinute: opts.failuresPerMinute, requestsPerMinute: opts.requestsPerMinute, maxKeys: opts.maxAddresses })
  let refused = 0
  let lastLogAt = -Infinity

  return async (c, next) => {
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
    const address = clientAddress(env?.incoming?.socket?.remoteAddress, c.req.header('x-forwarded-for'), list)
    const key = address === null ? 'unknown' : addressKey(address)
    const t = now()
    const taken = buckets.take(key, t)
    if (!taken.ok) {
      refused++
      if (t - lastLogAt >= LOG_EVERY_MS) {
        log(`Webhooks: address limit refused ${refused} request(s) since the last line`)
        refused = 0
        lastLogAt = t
      }
      c.header('Retry-After', String(taken.retryAfterSeconds))
      c.header('Cache-Control', 'no-store')
      return c.body(null, 429)
    }
    await next()
    if (notAFailure(c.res.status)) buckets.giveBackFailure(key)
  }
}
