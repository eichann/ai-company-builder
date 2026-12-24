/**
 * Webhooks (`.claude/rules/webhooks.md`, PR 1): a mouth an outside service sends its events to, and the owner /
 * admin side of it. Nothing runs on an event yet — it is checked, kept once, and shown to owners and admins.
 *
 * This module never names a service: which events and fields a service sends is its connector's declaration
 * (`events`, each field typed; `signature: { scheme: standard_webhooks }`); the envelope and the signature are ACB's
 * standard (`shared/core/outside-events.ts`, Standard Webhooks on the wire).
 *
 * `receive`'s order (each step answers before anything after it runs; nothing is written before the signature):
 * the id's shape (401) → the size (413) → the vault on (503: server-wide, says nothing of the company) → the endpoint's
 * company from its id (the control plane's one lookup; the request names no company), the endpoint through that
 * company's handle, its connector installed with the very package on the shelf, declaring Standard Webhooks and every
 * event field's shape, still on the connection the secret was made for (else the same empty 401) → the headers, the
 * window, one of the `v1` signatures made with the current secret or the previous one during its grace (401) → the
 * switches: the endpoint on, the connector on, the operator's stop (503) → `webhook-id` = the envelope's id, the
 * envelope against the declared events (400; a well-formed envelope of an undeclared type: 200 `ignored`, counted, not kept) → after the last await, in one synchronous stretch: what was decided on
 * is read again (endpoint on, the secret that matched still valid, same install — a stop, a revocation or a new
 * connection made meanwhile wins), then one transaction: a second delivery (200 duplicate), the limits (429), kept (200).
 * Every refusal before the signature is the same empty 401 after one HMAC over the body — but a secret that cannot be
 * opened now because the vault cannot be used says nothing of the signature: 503, sent again later.
 *
 * The owners' side writes one `plugin_history` line per change of an endpoint (created, secret rotated / revoked,
 * turned on / off), with ids and versions only: the plugin's own history, beside its install and connection lines.
 */
import { outsideName } from './outside-words'
import {
  OUTSIDE_EVENT_MAX_BYTES, WEBHOOK_SECRET_PREFIX, outsideSignedContent, outsideTimestampFresh, outsideWindowSeconds, readOutsideEnvelope,
  outsideFieldRules, outsideWebhookPossible, webhookHeadersOk, webhookSecretKey, webhookSignatures, type OutsideEventError, type OutsideFieldRule,
} from '../../shared/core/outside-events'
import { PLUGIN_ID_RE, STANDARD_WEBHOOK_HEADERS, type PluginManifest } from '../../shared/core/plugin-declaration'
import type { OutsideEventView, WebhookEndpointCreated, WebhookEndpointProblem, WebhookEndpointView, WebhookEndpointsAnswer } from '../../shared/types/webhooks'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { PluginInstallRow } from '../ports/plugins'
import { openedNow, VAULT_UNAVAILABLE, type SealedSecret } from '../ports/secret-cipher'
import type { Transactions } from '../ports/transactions'
import type { WebhookEndpointDirectory, WebhookEndpointRow, WebhookSigner } from '../ports/webhooks'
import { requireFullAccess, type Member } from './access'
import { webhookSealContext, type BrokerVault } from './broker-vault'
import { ok, refuse, type Outcome } from './outcome'
import type { PluginShelf } from './plugins'
import { logId, safeLog, type SafeLog } from '../lib/error-log'

/** Events one endpoint takes in a minute. */
export const OUTSIDE_PER_MINUTE = 120
/** Events a company takes in 24 hours, all endpoints together. */
export const OUTSIDE_PER_DAY = 5000
/**
 * Received events are kept this long (the server clock removes older ones). Long enough for an admin to check a
 * delivery and for a correctly re-signed late re-send of the same id to still be a duplicate — not only the window.
 */
export const OUTSIDE_KEEP_DAYS = 30
/** After a normal rotation the secret before keeps signing this long (the sender switches meanwhile). */
export const WEBHOOK_ROTATION_GRACE_HOURS = 24
const PAGE = 50
/** Opened secrets kept in memory (per endpoint and ciphertext): how long, and how many at most. */
const OPENED_KEEP_MS = 5 * 60_000
const OPENED_MAX = 1000
/** An endpoint id: `wh_` + 256 random bits in base64url — the whole address, so it must not be guessable. */
export const ENDPOINT_ID_RE = /^wh_[A-Za-z0-9_-]{43}$/
/** A key no endpoint has: an unknown endpoint still costs one HMAC, so the time taken tells less. */
const NO_ENDPOINT_KEY = Buffer.alloc(32).toString('base64')
const PLUGIN_ID_MAX = 40
const BEFORE_RE = /^(\d{4}-\d{2}-\d{2}T[0-9:.]{1,20}Z)~([A-Za-z0-9-]{1,64})$/
const RETRY_AFTER_LIMIT_SECONDS = 60
const RETRY_AFTER_STOPPED_SECONDS = 300
const RETRY_AFTER_VAULT_SECONDS = 60

const FORBIDDEN = '外からの知らせの受け口は、持ち主と管理者だけが扱えます'
const NOT_FOUND = { error: 'この受け口はありません', code: 'WEBHOOK_ENDPOINT_NOT_FOUND' }
const SECRET_CHANGED = { error: 'ほかの人がこの受け口の秘密を先に作り直しました。画面を読み直してから、もう一度選んでください', code: 'WEBHOOK_SECRET_CHANGED' }

export type OutsideReceiveAnswer =
  | { status: 200; json: { ok: true; duplicate?: true; ignored?: true } }
  | { status: 400 | 429 | 503; json: { error: OutsideEventError }; retryAfterSeconds?: number }
  | { status: 401 | 413 }

export interface WebhookDeps {
  companyData: CompanyDataSource
  /** The company of an endpoint by its id (control plane): the request names no company. */
  directory: WebhookEndpointDirectory
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  signer: WebhookSigner
  vault: Pick<BrokerVault, 'status' | 'sealConnector' | 'openSigningKey'>
  shelf: Pick<PluginShelf, 'find' | 'isStopped'>
  /** The server's public origin (the URL handed to the outside service). */
  publicUrl(): string
  /** Warnings: reason codes and ids only, never a body, header or secret. Default console. */
  log?: Pick<SafeLog, 'warn'>
}

type Signature = NonNullable<NonNullable<PluginManifest['calling']>['signature']>
type Connector = { install: PluginInstallRow; manifest: PluginManifest; signature: Signature; rules: Record<string, Record<string, OutsideFieldRule>> }

const sealContext = webhookSealContext
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function createWebhooks(deps: WebhookDeps) {
  const { companyData, clock, ids, signer, vault, shelf, transactions } = deps
  const log = deps.log ?? safeLog

  /** The connector the endpoint reads, as installed now: its declaration, whatever its switches say. */
  function connectorOf(companyId: string, pluginId: string, boundTo: string | null): { ok: true; c: Connector } | { ok: false; problem: WebhookEndpointProblem } {
    const install = companyData.forCompany(companyId).plugins.install(pluginId)
    if (!install) return { ok: false, problem: 'connector-missing' }
    const found = shelf.find(companyId, pluginId, install.version)
    if (!found || found.pkg.manifest.role !== 'connector') return { ok: false, problem: 'connector-missing' }
    if (found.fingerprint !== install.fingerprint) return { ok: false, problem: 'package-changed' }
    const manifest = found.pkg.manifest
    const signature = manifest.calling?.signature
    // The one scheme this endpoint verifies; every event field must declare its shape (the admin's offer asks the same).
    const rules = outsideFieldRules(manifest.events)
    if (!signature || !rules || !outsideWebhookPossible(manifest)) return { ok: false, problem: 'no-signature' }
    // The secret was made for one outside account: after a new connection it authenticates nothing until renewed.
    if (boundTo !== null && install.connectionId !== boundTo) return { ok: false, problem: 'connection-changed' }
    return { ok: true, c: { install, manifest, signature, rules } }
  }

  /** The switches, after the signature: the endpoint, the connector's own, the operator's stop file. */
  async function stopped(row: WebhookEndpointRow, c: Connector): Promise<WebhookEndpointProblem | null> {
    if (!row.enabled) return 'off'
    if (!c.install.enabled) return 'connector-off'
    if (await shelf.isStopped(c.install.pluginId, c.install.version)) return 'connector-stopped'
    return null
  }

  // Opened secrets, kept in memory a few minutes by endpoint and the whole sealed value (a new secret is a new sealed value, so a
  // rotation or revocation is never served from here): an unsigned flood does not unseal (a KMS call later) each time.
  const opened = new Map<string, { secret: string; until: number }>()
  /** The secret; null when it no longer opens; or that the vault cannot be used now. */
  async function open(companyId: string, endpointId: string, sealed: SealedSecret | null): Promise<{ secret: string | null } | { stop: typeof VAULT_UNAVAILABLE }> {
    if (!sealed) return { secret: null }
    const key = `${companyId}\u0000${endpointId}\u0000${JSON.stringify(sealed)}`
    const hit = opened.get(key)
    if (hit && hit.until > clock.nowMs()) return { secret: hit.secret }
    try {
      const now = await openedNow(vault.openSigningKey(sealContext(companyId, endpointId), sealed))
      if ('stop' in now) return now
      const secret = now.value
      if (opened.size >= OPENED_MAX) opened.clear()
      opened.set(key, { secret, until: clock.nowMs() + OPENED_KEEP_MS })
      return { secret }
    } catch {
      return { secret: null }
    }
  }

  function secretsOf(companyId: string, endpointId: string) {
    try {
      return companyData.forCompany(companyId).webhooks.secrets(endpointId)
    } catch {
      return null
    }
  }

  async function problemOf(companyId: string, row: WebhookEndpointRow): Promise<WebhookEndpointProblem | null> {
    if (!vault.status().enabled) return 'vault-off'
    const c = connectorOf(companyId, row.pluginId, row.connectionId)
    if (!c.ok) return c.problem
    const current = await open(companyId, row.id, secretsOf(companyId, row.id)?.current ?? null)
    if ('stop' in current) return current.stop
    if (current.secret === null || webhookSecretKey(current.secret) === null) return 'secret-unreadable'
    return stopped(row, c.c)
  }

  const urlOf = (endpointId: string) => `${deps.publicUrl().replace(/\/+$/, '')}/api/webhooks/${encodeURIComponent(endpointId)}`
  const newEndpointId = () => `wh_${Buffer.from(ids.newToken(), 'hex').toString('base64url')}`
  const newSecret = () => `${WEBHOOK_SECRET_PREFIX}${signer.newSecretKey()}`
  const graceOver = (until: string | null, nowMs: number) => until === null || Date.parse(until) <= nowMs

  async function viewOf(companyId: string, row: WebhookEndpointRow, last: Record<string, string>): Promise<WebhookEndpointView> {
    const install = companyData.forCompany(companyId).plugins.install(row.pluginId)
    const manifest = install ? shelf.find(companyId, row.pluginId, install.version)?.pkg.manifest : undefined
    return {
      id: row.id, pluginId: row.pluginId, label: manifest ? outsideName(manifest) : row.pluginId, url: urlOf(row.id),
      enabled: row.enabled, problem: await problemOf(companyId, row), eventTypes: Object.keys(manifest?.events ?? {}),
      secretVersion: row.secretVersion, previousValidUntil: graceOver(row.previousValidUntil, clock.nowMs()) ? null : row.previousValidUntil,
      lastReceivedAt: last[row.id] ?? null,
      ignored: row.ignoredCount > 0 ? { count: row.ignoredCount, lastType: row.ignoredLastType, lastAt: row.ignoredLastAt } : null,
      createdAt: row.createdAt, createdBy: row.createdBy, secretSetAt: row.secretSetAt, secretSetBy: row.secretSetBy,
      updatedAt: row.updatedAt, updatedBy: row.updatedBy,
    }
  }

  const history = (companyId: string, pluginId: string, action: string, by: string, at: string, change: Record<string, unknown>) =>
    companyData.forCompany(companyId).plugins.addHistory({ id: ids.newId(), pluginId, action, at, by, change: JSON.stringify(change) })

  const stop = (retryAfterSeconds = RETRY_AFTER_STOPPED_SECONDS): OutsideReceiveAnswer => ({ status: 503, json: { error: 'STOPPED' }, retryAfterSeconds })

  /** A new secret for the endpoint: `grace` keeps the one before signing for a while (a normal rotation). */
  async function changeSecret(member: Member, endpointId: string, body: unknown, grace: boolean): Promise<Outcome<WebhookEndpointCreated>> {
    const who = requireFullAccess(member, FORBIDDEN)
    if (!who.ok) return who
    if (!isObj(body) || !Number.isInteger(body.secretVersion)) return refuse('bad-request', 'Body: { secretVersion: integer }')
    const expectedVersion = body.secretVersion as number
    const store = companyData.forCompany(member.companyId).webhooks
    const row = ENDPOINT_ID_RE.test(endpointId) ? store.endpoint(endpointId) : null
    if (!row) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
    if (row.secretVersion !== expectedVersion) return refuse('conflict', SECRET_CHANGED.error, { code: SECRET_CHANGED.code, secretVersion: row.secretVersion })
    if (!vault.status().enabled) return refuse('unavailable', '鍵の金庫が使えないため、秘密を作り直せません', { code: 'BROKER_OFF' })
    const secret = newSecret()
    const sealed = await vault.sealConnector(sealContext(member.companyId, row.id), secret)
    const at = clock.now()
    // The new secret is for the connector's connection of now (after a new connection, the explicit renewal).
    const connectionId = companyData.forCompany(member.companyId).plugins.install(row.pluginId)?.connectionId ?? row.connectionId
    const connectionChanged = connectionId !== row.connectionId
    // The one before keeps signing only in a normal rotation on the same connection; a revocation ends it at once.
    const keep = grace && !connectionChanged ? secretsOf(member.companyId, row.id)?.current ?? null : null
    const previousValidUntil = keep ? new Date(clock.nowMs() + WEBHOOK_ROTATION_GRACE_HOURS * 3_600_000).toISOString() : null
    const changed = transactions.run(() => {
      if (!store.changeSecret(row.id, { expectedVersion, current: sealed, previous: keep, previousValidUntil, connectionId, at, by: member.userId })) return false
      history(member.companyId, row.pluginId, grace ? 'webhook-rotate' : 'webhook-revoke', member.userId, at,
        { endpointId: row.id, secretVersion: expectedVersion + 1, previousValidUntil, ...(connectionChanged ? { connectionChanged: true } : {}) })
      return true
    })
    if (!changed) {
      const now = store.endpoint(row.id)
      return now
        ? refuse('conflict', SECRET_CHANGED.error, { code: SECRET_CHANGED.code, secretVersion: now.secretVersion })
        : refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
    }
    return ok({ endpoint: await viewOf(member.companyId, store.endpoint(row.id) as WebhookEndpointRow, store.lastReceived()), secret })
  }

  return {
    /**
     * One delivery from outside. `header` reads a request header by name (any case); `rawBody` is the body exactly
     * as received (the signature covers it). Never logs or keeps the body, a header or a secret.
     */
    async receive(endpointId: string, header: (name: string) => string | undefined, rawBody: string): Promise<OutsideReceiveAnswer> {
      // One shape of refusal for an unknown endpoint, a wrong signature or another company's: the empty 401, after the
      // same kind of work (an HMAC over the body), so neither the answer nor much of its time tells them apart.
      const refused = (): OutsideReceiveAnswer => {
        signer.same(signer.sha256Base64(NO_ENDPOINT_KEY, rawBody), '')
        return { status: 401 }
      }
      if (!ENDPOINT_ID_RE.test(endpointId)) return refused()
      if (Buffer.byteLength(rawBody, 'utf8') > OUTSIDE_EVENT_MAX_BYTES) return { status: 413 }
      // Server-wide: without the vault no secret opens, for any company.
      if (!vault.status().enabled) return stop()

      const companyId = deps.directory.companyOf(endpointId)
      if (companyId === null) return refused()
      const store = companyData.forCompany(companyId).webhooks
      const row = store.endpoint(endpointId)
      if (!row) return refused()
      // Not logged: an unsigned caller could fill the log. The admin's list shows the problem.
      const found = connectorOf(companyId, row.pluginId, row.connectionId)
      if (!found.ok) return refused()
      const { c } = found
      const id = header(STANDARD_WEBHOOK_HEADERS.id)
      const timestamp = header(STANDARD_WEBHOOK_HEADERS.timestamp)
      const given = webhookSignatures(header(STANDARD_WEBHOOK_HEADERS.signature))
      const windowSeconds = outsideWindowSeconds(c.signature.maxAge) as number
      if (!webhookHeadersOk(id, timestamp) || !given || !outsideTimestampFresh(timestamp as string, clock.nowMs(), windowSeconds)) return refused()

      // The current secret, and the one before while its grace lasts.
      const seen = secretsOf(companyId, row.id)
      if (!seen) return refused()
      const candidates: Array<{ which: 'current' | 'previous'; sealed: SealedSecret }> = [{ which: 'current', sealed: seen.current }]
      if (seen.previous && !graceOver(seen.previousValidUntil, clock.nowMs())) candidates.push({ which: 'previous', sealed: seen.previous })
      const content = outsideSignedContent(id as string, timestamp as string, rawBody)
      let matched: 'current' | 'previous' | null = null
      let unchecked = false
      for (const candidate of candidates) {
        const now = await open(companyId, row.id, candidate.sealed)
        if ('stop' in now) { unchecked = true; continue }
        const key = webhookSecretKey(now.secret ?? '')
        if (key === null) continue
        const expected = signer.sha256Base64(key, content)
        // Every signature is compared (constant time each), whichever matches.
        let hit = false
        for (const g of given) if (signer.same(expected, g)) hit = true
        if (hit && matched === null) matched = candidate.which
      }
      // A secret that could not be opened now may be the one that signed: not refused, sent again.
      if (matched === null) return unchecked ? stop(RETRY_AFTER_VAULT_SECONDS) : refused()

      // Signed by this endpoint's own secret: from here the answers may say why.
      const off = await stopped(row, c)
      if (off) return stop()

      let parsed: unknown
      try { parsed = JSON.parse(rawBody) } catch { return { status: 400, json: { error: 'BAD_ENVELOPE' } } }
      // One id per event: the signed `webhook-id` is the envelope's.
      if (!isObj(parsed) || parsed.id !== id) return { status: 400, json: { error: 'BAD_ENVELOPE' } }
      const read = readOutsideEnvelope(parsed, c.rules)
      // A type the declaration does not name is accepted and not used: counted by its name, never kept (below).
      const ignoredType = !read.ok && read.error === 'UNKNOWN_EVENT_TYPE' ? (parsed as { type: string }).type : null
      if (!read.ok && ignoredType === null) return { status: 400, json: { error: read.error as OutsideEventError } }

      // After the last await: read again what was decided on, in the same synchronous stretch as the write, so a stop,
      // a revocation or a new connection made while this delivery waited wins (server.md: a stop always wins).
      const rowNow = store.endpoint(row.id)
      const secretsNow = secretsOf(companyId, row.id)
      const stillSigns = matched === 'current'
        ? secretsNow?.current.ciphertext === seen.current.ciphertext
          || (secretsNow?.previous?.ciphertext === seen.current.ciphertext && !graceOver(secretsNow?.previousValidUntil ?? null, clock.nowMs()))
        : secretsNow?.previous?.ciphertext === seen.previous?.ciphertext && !graceOver(secretsNow?.previousValidUntil ?? null, clock.nowMs())
      if (!rowNow || !stillSigns || rowNow.connectionId !== row.connectionId) return { status: 401 }
      const installNow = companyData.forCompany(companyId).plugins.install(c.install.pluginId)
      if (!rowNow.enabled || !installNow || !installNow.enabled || installNow.version !== c.install.version
        || installNow.fingerprint !== c.install.fingerprint || installNow.connectionId !== row.connectionId) return stop()

      const nowMs = clock.nowMs()
      const iso = (ms: number) => new Date(ms).toISOString()
      if (ignoredType !== null || !read.ok) {
        store.countIgnored(row.id, ignoredType ?? '', iso(nowMs))
        return { status: 200, json: { ok: true, ignored: true } }
      }
      const taken = store.take({
        id: ids.newId(), pluginId: c.install.pluginId, pluginVersion: c.install.version, pluginFingerprint: c.install.fingerprint,
        connectionId: row.connectionId, endpointId: row.id, externalId: read.event.externalId, envelopeVersion: read.event.version,
        type: read.event.type, occurredAt: read.event.occurredAt, receivedAt: iso(nowMs), fields: JSON.stringify(read.event.fields),
      }, {
        minuteFrom: iso(nowMs - 60_000), perMinute: OUTSIDE_PER_MINUTE,
        dayFrom: iso(nowMs - 24 * 3_600_000), perDay: OUTSIDE_PER_DAY,
      })
      if (taken === 'over-limit') {
        log.warn('webhooks', 'over the limit', { company: logId(companyId), endpoint: logId(row.id) })
        return { status: 429, json: { error: 'OVER_LIMIT' }, retryAfterSeconds: RETRY_AFTER_LIMIT_SECONDS }
      }
      return taken === 'duplicate' ? { status: 200, json: { ok: true, duplicate: true } } : { status: 200, json: { ok: true } }
    },

    /** The server clock's retention: events received over `OUTSIDE_KEEP_DAYS` ago go, whether new ones arrive or not. */
    expire(companyId: string): number {
      return companyData.forCompany(companyId).webhooks.expire(new Date(clock.nowMs() - OUTSIDE_KEEP_DAYS * 24 * 3_600_000).toISOString())
    },

    /** The company's endpoints and its events: the newest, one outside id (`eventId`), or a page (`before`) (owners and admins). */
    async list(member: Member, query: { eventId?: string; before?: string; pluginId?: string } = {}): Promise<Outcome<WebhookEndpointsAnswer>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      const store = companyData.forCompany(member.companyId).webhooks
      const before = query.before !== undefined ? BEFORE_RE.exec(query.before) : null
      if (query.before !== undefined && !before) return refuse('bad-request', 'before: <receivedAt>~<id>')
      if (query.eventId !== undefined && (typeof query.eventId !== 'string' || query.eventId.length === 0 || query.eventId.length > 128)) {
        return refuse('bad-request', 'eventId: the outside id of an event')
      }
      // One connector's endpoint and events (its admin page): narrowed before the page is cut. Only narrows what an owner / admin sees anyway.
      const pluginId = query.pluginId
      if (pluginId !== undefined && (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId) || pluginId.length > PLUGIN_ID_MAX)) {
        return refuse('bad-request', 'pluginId: a connector id')
      }
      const last = store.lastReceived()
      const endpoints = await Promise.all(store.endpoints().filter(r => pluginId === undefined || r.pluginId === pluginId).map(r => viewOf(member.companyId, r, last)))
      const rows = store.events({
        limit: PAGE,
        ...(pluginId !== undefined ? { pluginId } : {}),
        ...(query.eventId !== undefined ? { externalId: query.eventId } : {}),
        ...(before ? { before: { receivedAt: before[1], id: before[2] } } : {}),
      })
      const events: OutsideEventView[] = rows.map(e => ({
        id: e.id, pluginId: e.pluginId, endpointId: e.endpointId, externalId: e.externalId, type: e.type, test: e.type === 'acb.test',
        envelopeVersion: e.envelopeVersion, pluginVersion: e.pluginVersion,
        occurredAt: e.occurredAt, receivedAt: e.receivedAt, fields: JSON.parse(e.fields) as OutsideEventView['fields'],
        state: e.state, routedWorkId: e.routedWorkId,
      }))
      const tail = rows.at(-1)
      return ok({ endpoints, events, nextBefore: query.eventId === undefined && rows.length === PAGE && tail ? `${tail.receivedAt}~${tail.id}` : null })
    },

    /** A new endpoint for a connector declaring Standard Webhooks; its secret is answered this once. */
    async create(member: Member, body: unknown): Promise<Outcome<WebhookEndpointCreated>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      if (!isObj(body) || typeof body.pluginId !== 'string' || body.pluginId.length === 0 || body.pluginId.length > PLUGIN_ID_MAX) {
        return refuse('bad-request', 'Body: { pluginId }')
      }
      const pluginId = body.pluginId
      if (!vault.status().enabled) return refuse('unavailable', '鍵の金庫が使えないため、受け口を作れません', { code: 'BROKER_OFF' })
      const c = connectorOf(member.companyId, pluginId, null)
      if (!c.ok) return refuse('conflict', 'このつなぎ先は、外からの知らせを受け取れません（署名のやり方か、知らせの項目の形が宣言されていません）', { code: 'WEBHOOK_NOT_POSSIBLE', problem: c.problem })
      const store = companyData.forCompany(member.companyId).webhooks
      if (store.byPlugin(pluginId)) return refuse('conflict', 'このつなぎ先の受け口は、もうあります', { code: 'WEBHOOK_ENDPOINT_EXISTS' })
      const at = clock.now()
      const row: WebhookEndpointRow = {
        id: newEndpointId(), pluginId, connectionId: c.c.install.connectionId, enabled: true, secretVersion: 1, previousValidUntil: null,
        ignoredCount: 0, ignoredLastType: null, ignoredLastAt: null,
        createdAt: at, createdBy: member.userId, secretSetAt: at, secretSetBy: member.userId, updatedAt: at, updatedBy: member.userId,
      }
      const secret = newSecret()
      const sealed = await vault.sealConnector(sealContext(member.companyId, row.id), secret)
      const added = transactions.run(() => {
        if (!store.add(row, sealed)) return false
        history(member.companyId, pluginId, 'webhook-create', member.userId, at, { endpointId: row.id, secretVersion: 1 })
        return true
      })
      if (!added) return refuse('conflict', 'このつなぎ先の受け口は、もうあります', { code: 'WEBHOOK_ENDPOINT_EXISTS' })
      return ok({ endpoint: await viewOf(member.companyId, row, {}), secret })
    },

    /** A normal rotation: a new secret, answered this once; the one before keeps signing for the grace period. */
    rotateSecret: (member: Member, endpointId: string, body: unknown) => changeSecret(member, endpointId, body, true),
    /** An emergency: a new secret, answered this once; the one before stops at once. */
    revokeSecret: (member: Member, endpointId: string, body: unknown) => changeSecret(member, endpointId, body, false),

    /** The endpoint's own switch: off, nothing more is taken from the next delivery on. */
    async setEnabled(member: Member, endpointId: string, body: unknown): Promise<Outcome<WebhookEndpointView>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      if (!isObj(body) || typeof body.enabled !== 'boolean') return refuse('bad-request', 'Body: { enabled: boolean }')
      const enabled = body.enabled
      const store = companyData.forCompany(member.companyId).webhooks
      const row = ENDPOINT_ID_RE.test(endpointId) ? store.endpoint(endpointId) : null
      if (!row) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      const at = clock.now()
      const done = transactions.run(() => {
        if (!store.setEnabled(row.id, enabled, at, member.userId)) return false
        if (row.enabled !== enabled) history(member.companyId, row.pluginId, enabled ? 'webhook-enable' : 'webhook-disable', member.userId, at, { endpointId: row.id })
        return true
      })
      if (!done) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      return ok(await viewOf(member.companyId, store.endpoint(row.id) as WebhookEndpointRow, store.lastReceived()))
    },
  }
}

export type Webhooks = ReturnType<typeof createWebhooks>
