/**
 * The key broker's short-lived tokens (K3, .claude/rules/key-broker.md).
 *
 * - `issue` (POST …/me/broker-tokens, any member, from the desktop app): an
 *   unguessable `acb_tok_` + 256 random bits, scoped to the member, company,
 *   the services they can use now, the conversation and its department;
 *   15–60 minutes. Only its sha256 is stored; the value is answered once.
 * - `revoke` (the member's own token) and `revokeAll` (the emergency stop, M2).
 * - `validate` is for the relay (K4): token → grant (which key, where it may
 *   go). It re-decides the key on every call, so disabling or deleting a key,
 *   changing who may use it, the service's rule, or removing the member takes
 *   effect at once — a token is never a copy of a permission.
 * - Several company keys the member may use for a service: the connector
 *   plugin's key, else the one the admin chose (「このサービスは、この鍵を使う」),
 *   else none — `key-not-chosen`, the admin is asked; never the first registered.
 */
import {
  BROKER_TOKEN_PREFIX,
  BROKER_TOKEN_TTL_MINUTES,
  NO_BROKER_CAPS,
  builtinBrokerService,
  chooseBrokerKeySource,
  clampBrokerTokenTtl,
  decideCompanyKey,
  settleCompanyKey,
  isPersonRelayService,
  isValidBrokerServiceName,
  looksLikeBrokerToken,
  upgradeBrokerAudience,
  type BrokerCaps,
  type BrokerDestinations,
  type BrokerKeyScope,
} from '../../shared/core/key-broker'
import type { BrokerTokenIssued, BrokerUnavailableReason } from '../../shared/types/key-broker'
import type { Clock, IdGenerator } from '../ports/clock'
import type { BrokerKeyRepository, BrokerKeyRow, BrokerTokenRepository, TokenDigest } from '../ports/key-broker'
import type { MembershipRepository } from '../ports/memberships'
import type { Member } from './access'
import type { BrokerVault } from './broker-vault'
import type { KeyBrokerService } from './key-broker'
import { ok, refuse, type Outcome } from './outcome'

/** Live tokens one member may hold in a company (a new conversation takes one). */
export const BROKER_TOKENS_PER_MEMBER = 50
const MAX_SERVICES = 20
const DAY_MS = 86_400_000

export interface BrokerTokenDeps {
  brokerTokens: BrokerTokenRepository
  brokerKeys: BrokerKeyRepository
  brokerVault: BrokerVault
  keyBroker: KeyBrokerService
  memberships: MembershipRepository
  tokenDigest: TokenDigest
  clock: Clock
  ids: IdGenerator
  /** The server's token lifetime (BROKER_TOKEN_TTL_MINUTES), clamped to 15–60. */
  ttlMinutes: number
  /**
   * The company key a connector plugin's connection uses for the service
   * (plugins.md), or null: with several company keys the member may use, the
   * relay uses that one — the same key as the connector, not whichever was
   * registered first (staging: an old practice key went to the real service).
   */
  connectionKeyId?: (companyId: string, service: string) => string | null
  /**
   * Services relayed with the member's own permission instead of a key (「本人の許可で中継する」:
   * `google`, google-connector.md "The relay") that the company offers now. A token covers them
   * like a keyed service (the app then hands `ACB_GOOGLE_*` to scripts); every call is decided
   * again by that relay. Not offered → `unknown-service` (the app sets nothing for it).
   */
  personRelaysOffered?: (companyId: string) => string[]
}

/** What the relay may do with a validated token (no key value: that is `vault.reveal(companyId, keyId)`). */
export interface BrokerGrant {
  tokenId: string
  companyId: string
  userId: string
  conversationId: string
  department: string | null
  service: string
  keyId: string
  source: BrokerKeyScope
  destinations: BrokerDestinations
  caps: BrokerCaps
  allowPrivateContent: boolean
}

export type BrokerTokenRefusal =
  | 'broker-off' | 'malformed' | 'unknown' | 'expired' | 'revoked' | 'not-member' | 'service-not-granted' | 'no-key'
  /** The key that would apply is stopped by an admin (no other key to fall back to). */
  | 'key-stopped'
  /** Several company keys the member may use, and the admin has not chosen which one the service uses. */
  | 'key-not-chosen'

/** Whose live token it was, when it was valid up to choosing a key (for the call's record). */
export interface BrokerTokenHolder {
  tokenId: string
  companyId: string
  userId: string
  conversationId: string
  department: string | null
}

function parseJson<T>(text: string, fallback: T): T {
  try { return JSON.parse(text) as T } catch { return fallback }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/

export function createBrokerTokenService(deps: BrokerTokenDeps) {
  const { brokerTokens, brokerKeys, brokerVault, keyBroker, memberships, tokenDigest, clock, ids } = deps
  const ttlMax = clampBrokerTokenTtl(deps.ttlMinutes)

  /**
   * The company key for this member's call (owner decision 2026-12-12, `decideCompanyKey`): ① the service's company
   * keys they may use (the people the key names, read now — any status, so stopping the chosen key never silently hands
   * over another); ② with two or more, the department the app sent narrows them (a clue: it never lets a key in), then
   * the connector plugin's key, else the key the admin chose; else 'not-chosen' (ask the admin) — or 'unsettled' when
   * the clue did not narrow. null: none applies.
   */
  function companyKey(
    companyId: string, userId: string, department: string | null, service: string, rows: BrokerKeyRow[], includeStopped: boolean,
  ): BrokerKeyRow | 'not-chosen' | 'unsettled' | null {
    const keys = rows.filter(r => r.scope === 'company' && r.service === service)
      .map(row => ({ id: row.id, audience: upgradeBrokerAudience(parseJson<unknown>(row.audience, null)), active: row.status === 'active', row }))
    const decided = decideCompanyKey({
      keys,
      person: keyBroker.personOf(companyId, userId),
      hintDepartmentId: keyBroker.departmentIdOfFolder(companyId, department),
      includeStopped,
      connectionKeyId: deps.connectionKeyId?.(companyId, service) ?? null,
      chosenKeyId: keyBroker.chosenKeyId(companyId, service, rows),
    })
    return decided === null || typeof decided === 'string' ? decided : decided.row
  }

  /**
   * The key a request for `service` uses for this member now, under the
   * service's rule: the company key (`companyKey`) or their own active key
   * (when members may have own keys and its hosts are still allowed).
   * 'not-chosen': the company key would apply but the admin has not chosen
   * among several. Keys the clue did not settle ('unsettled') leave the member
   * their own key under 会社優先 — what they used before 12/12 — else ask the admin.
   */
  function resolveKey(
    companyId: string, userId: string, department: string | null, service: string,
    rows: BrokerKeyRow[] = brokerKeys.list(companyId), includeStopped = false,
  ): BrokerKeyRow | 'not-chosen' | null {
    const setting = keyBroker.serviceSetting(companyId, service)
    const live = (r: BrokerKeyRow) => includeStopped || r.status === 'active'
    const decided = companyKey(companyId, userId, department, service, rows, includeStopped)
    const own = keyBroker.memberKeysAllowed(companyId)
      ? rows.find(r => r.scope === 'user' && r.ownerUserId === userId && r.service === service && live(r)
        && parseJson<BrokerDestinations>(r.destinations, { hosts: [], pathPrefixes: [], models: [] }).hosts.every(h => setting.ownKeyHosts.includes(h))) ?? null
      : null
    const company = settleCompanyKey(decided, setting.rule, !!own)
    const source = chooseBrokerKeySource(setting.rule, { company: !!company, user: !!own })
    return source === 'company' ? company : source === 'user' ? own : null
  }

  /** No usable key: is it because an admin stopped the one that would apply (the emergency stop's 「鍵」)? */
  function stoppedReason(companyId: string, userId: string, department: string | null, service: string, rows?: BrokerKeyRow[]): 'key-stopped' | 'no-key' {
    return resolveKey(companyId, userId, department, service, rows, true) ? 'key-stopped' : 'no-key'
  }

  return {
    /** POST …/me/broker-tokens */
    issue(member: Member, body: unknown): Outcome<BrokerTokenIssued> {
      if (!isObject(body)) return refuse('bad-request', 'Body must be a JSON object')
      const { conversationId, department } = body
      if (typeof conversationId !== 'string' || !conversationId || conversationId.length > 200 || CONTROL.test(conversationId)) {
        return refuse('bad-request', 'conversationId is required (1–200 characters)')
      }
      if (department !== undefined && department !== null && (typeof department !== 'string' || !department || department.length > 255 || CONTROL.test(department))) {
        return refuse('bad-request', 'department must be a folder name or null')
      }
      if (body.services !== undefined && (!Array.isArray(body.services) || body.services.length > MAX_SERVICES || !body.services.every(isValidBrokerServiceName))) {
        return refuse('bad-request', `services must be up to ${MAX_SERVICES} service names`)
      }
      if (body.ttlMinutes !== undefined && (typeof body.ttlMinutes !== 'number' || !Number.isFinite(body.ttlMinutes))) {
        return refuse('bad-request', 'ttlMinutes must be a number')
      }
      if (!brokerVault.status().enabled) {
        return ok({ enabled: false, token: null, tokenId: null, expiresAt: null, services: [], unavailable: [] })
      }

      const folder = typeof department === 'string' ? department.normalize('NFC') : null
      const rows = brokerKeys.list(member.companyId)
      // What the member may know of (key-broker.md "Short-lived tokens"): the company's services and the services of
      // company keys (both in 「自分の鍵」) and of their own keys — never another member's own key, so neither the
      // default list nor an answer about a named service tells that someone else registered one.
      const known = new Set([
        ...keyBroker.knownServices(member.companyId),
        ...rows.filter(r => r.scope === 'company' || r.ownerUserId === member.userId).map(r => r.service),
      ])
      const personRelays = deps.personRelaysOffered?.(member.companyId) ?? []
      const requested = body.services !== undefined
        ? [...new Set(body.services as string[])]
        : [...new Set([...known, ...personRelays])]
      const granted: BrokerTokenIssued['services'] = []
      const unavailable: Array<{ service: string; reason: BrokerUnavailableReason }> = []
      for (const service of requested) {
        // The member's own permission, not a key: offered → covered (each call decides again); else nothing.
        if (isPersonRelayService(service)) {
          if (personRelays.includes(service)) granted.push({ service, source: 'user' })
          else unavailable.push({ service, reason: 'unknown-service' })
          continue
        }
        if (!known.has(service) && !builtinBrokerService(service)) { unavailable.push({ service, reason: 'unknown-service' }); continue }
        const key = resolveKey(member.companyId, member.userId, folder, service, rows)
        // Not chosen yet: granted, so the relay tells the AI to ask the admin (not 「自分の鍵」); validate decides again.
        if (key === 'not-chosen') granted.push({ service, source: 'company' })
        else if (key) granted.push({ service, source: key.scope as BrokerKeyScope })
        else unavailable.push({ service, reason: stoppedReason(member.companyId, member.userId, folder, service, rows) === 'key-stopped' ? 'stopped' : 'no-key' })
      }
      if (granted.length === 0) return ok({ enabled: true, token: null, tokenId: null, expiresAt: null, services: [], unavailable })

      const nowMs = clock.nowMs()
      const now = new Date(nowMs).toISOString()
      brokerTokens.pruneExpired(new Date(nowMs - DAY_MS).toISOString())
      if (brokerTokens.countLive(member.companyId, member.userId, now) >= BROKER_TOKENS_PER_MEMBER) {
        return refuse('rate-limited', 'Too many live broker tokens; try again later', { code: 'TOO_MANY_TOKENS', retryAfterSeconds: 60 })
      }
      const ttl = body.ttlMinutes === undefined
        ? ttlMax
        : Math.min(ttlMax, Math.max(BROKER_TOKEN_TTL_MINUTES.min, Math.round(body.ttlMinutes as number)))
      const token = `${BROKER_TOKEN_PREFIX}${ids.newToken()}`
      const tokenId = ids.newId()
      const expiresAt = new Date(nowMs + ttl * 60_000).toISOString()
      brokerTokens.insert({
        id: tokenId,
        companyId: member.companyId,
        userId: member.userId,
        tokenHash: tokenDigest.digest(token),
        services: JSON.stringify(granted.map(g => g.service)),
        department: folder,
        conversationId,
        createdAt: now,
        expiresAt,
        revokedAt: null,
      })
      return ok({ enabled: true, token, tokenId, expiresAt, services: granted, unavailable })
    },

    /** DELETE …/me/broker-tokens/:tokenId — the member's own token. */
    revoke(member: Member, tokenId: string): Outcome<{ revoked: true }> {
      return brokerTokens.revoke(member.companyId, member.userId, tokenId, clock.now())
        ? ok({ revoked: true })
        : refuse('not-found', 'Token not found')
    },

    /** Stop every live token of a member, or of the whole company (userId null) — the emergency stop (M2). */
    revokeAll(companyId: string, userId: string | null): number {
      return brokerTokens.revokeAll(companyId, userId, clock.now())
    },

    /**
     * For a person relay (`google`): is `token` a live token of a current member that covers
     * `service`? No key is resolved — the relay acts with that member's own permission, so the
     * token's member is the only identity used (never anything the request names).
     */
    holder(token: unknown, service: string): { ok: true; who: BrokerTokenHolder } | { ok: false; reason: BrokerTokenRefusal; who?: BrokerTokenHolder } {
      if (!brokerVault.status().enabled) return { ok: false, reason: 'broker-off' }
      if (!looksLikeBrokerToken(token)) return { ok: false, reason: 'malformed' }
      const row = brokerTokens.findByHash(tokenDigest.digest(token))
      if (!row) return { ok: false, reason: 'unknown' }
      if (row.revokedAt) return { ok: false, reason: 'revoked' }
      if (Date.parse(row.expiresAt) <= clock.nowMs()) return { ok: false, reason: 'expired' }
      if (memberships.roleOf(row.companyId, row.userId) === null) return { ok: false, reason: 'not-member' }
      const who: BrokerTokenHolder = { tokenId: row.id, companyId: row.companyId, userId: row.userId, conversationId: row.conversationId, department: row.department }
      if (!parseJson<string[]>(row.services, []).includes(service)) return { ok: false, reason: 'service-not-granted', who }
      return { ok: true, who }
    },

    /**
     * For the relay (K4): is `token` valid for `service` right now, and with
     * which key? Never logs or returns the token. The relay then reveals the
     * key with `vault.reveal(grant.companyId, grant.keyId)`.
     */
    validate(token: unknown, service: string): { ok: true; grant: BrokerGrant } | { ok: false; reason: BrokerTokenRefusal; who?: BrokerTokenHolder } {
      if (!brokerVault.status().enabled) return { ok: false, reason: 'broker-off' }
      if (!looksLikeBrokerToken(token)) return { ok: false, reason: 'malformed' }
      const row = brokerTokens.findByHash(tokenDigest.digest(token))
      if (!row) return { ok: false, reason: 'unknown' }
      if (row.revokedAt) return { ok: false, reason: 'revoked' }
      if (Date.parse(row.expiresAt) <= clock.nowMs()) return { ok: false, reason: 'expired' }
      const role = memberships.roleOf(row.companyId, row.userId)
      if (role === null) return { ok: false, reason: 'not-member' }
      const who: BrokerTokenHolder = { tokenId: row.id, companyId: row.companyId, userId: row.userId, conversationId: row.conversationId, department: row.department }
      if (!parseJson<string[]>(row.services, []).includes(service)) return { ok: false, reason: 'service-not-granted', who }
      const key = resolveKey(row.companyId, row.userId, row.department, service)
      if (key === 'not-chosen') return { ok: false, reason: 'key-not-chosen', who }
      if (!key) return { ok: false, reason: stoppedReason(row.companyId, row.userId, row.department, service), who }
      return {
        ok: true,
        grant: {
          tokenId: row.id,
          companyId: row.companyId,
          userId: row.userId,
          conversationId: row.conversationId,
          department: row.department,
          service,
          keyId: key.id,
          source: key.scope as BrokerKeyScope,
          destinations: parseJson<BrokerDestinations>(key.destinations, { hosts: [], pathPrefixes: [], models: [] }),
          caps: { ...NO_BROKER_CAPS, ...parseJson<Partial<BrokerCaps>>(key.caps, {}) },
          allowPrivateContent: key.allowPrivateContent,
        },
      }
    },
  }
}

export type BrokerTokenService = ReturnType<typeof createBrokerTokenService>
