/**
 * Webhooks (`.claude/rules/webhooks.md`, PR 1): a mouth an outside service sends its events to, and
 * the owner / admin side of it. Nothing runs on an event yet — it is checked, kept once, and shown to owners and
 * admins.
 *
 * This module never names a service: which events and fields a service sends, and the names of its signature
 * headers, are its connector's declaration (`events`, `signature`); the envelope and the scheme are ACB's standard
 * (`shared/core/outside-events.ts`).
 *
 * `receive`'s order (each step answers before anything after it runs; nothing is written before the signature):
 * the id's shape (401) → the size (413) → the vault on (503: server-wide, says nothing of the company) → the endpoint's
 * company from its id (the control plane's one lookup; the request names no company), the endpoint through that
 * company's handle, its connector installed with the very package on the shelf, a contract-3 connector declaring the
 * scheme, still on the connection the secret was made for (else the same empty 401) → the signature with the endpoint's
 * own secret within the declared window (401) → the switches: the endpoint on, the connector on, the operator's stop
 * (503) → the envelope against the declared events (400) → after the last await, in one synchronous stretch: what was
 * decided on is read again (endpoint on, same secret, same install — a stop or a new secret made meanwhile wins), then
 * one transaction: a second delivery (200 duplicate), the limits (429), kept (200).
 */
import { outsideName } from './outside-words'
import {
  OUTSIDE_EVENT_MAX_BYTES, OUTSIDE_SIGNATURE_PREFIX, outsideSignatureHeadersOk, outsideSignedText, outsideTimestampFresh,
  outsideWindowSeconds, readOutsideEnvelope, type OutsideEventError,
} from '../../shared/core/outside-events'
import type { PluginManifest } from '../../shared/core/plugins'
import type { OutsideEventView, WebhookEndpointCreated, WebhookEndpointProblem, WebhookEndpointView, WebhookEndpointsAnswer } from '../../shared/types/webhooks'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { WebhookEndpointDirectory, WebhookEndpointRow } from '../ports/webhooks'
import type { SealedSecret } from '../ports/secret-cipher'
import type { PluginInstallRow } from '../ports/plugins'
import type { HmacSigner } from '../ports/slack'
import { requireFullAccess, type Member } from './access'
import type { BrokerVault, ConnectorSecretContext } from './broker-vault'
import { ok, refuse, type Outcome } from './outcome'
import type { PluginShelf } from './plugin-shelf'
import { CALL_SIGNATURE_SCHEMES } from '../../shared/core/plugin-declaration'

/** Events one endpoint takes in a minute. */
export const OUTSIDE_PER_MINUTE = 120
/** Events a company takes in 24 hours, all endpoints together. */
export const OUTSIDE_PER_DAY = 5000
/** Events are kept this long (the duplicate check needs only the signature's window). */
export const OUTSIDE_KEEP_DAYS = 30
const RECENT_EVENTS = 50
/** An endpoint id: `wh_` + 256 random bits in base64url — the whole address, so it must not be guessable. */
const ENDPOINT_ID_RE = /^wh_[A-Za-z0-9_-]{43}$/
/** A key no endpoint has: an unknown endpoint still costs one HMAC, so the time taken tells little. */
const NO_ENDPOINT_KEY = 'acb-no-such-webhook-endpoint'
const PLUGIN_ID_MAX = 40
const RETRY_AFTER_LIMIT_SECONDS = 60
const RETRY_AFTER_STOPPED_SECONDS = 300

const FORBIDDEN = '外からの知らせの受け口は、持ち主と管理者だけが扱えます'
const NOT_FOUND = { error: 'この受け口はありません', code: 'WEBHOOK_ENDPOINT_NOT_FOUND' }

export type OutsideReceiveAnswer =
  | { status: 200; json: { ok: true; duplicate?: true } }
  | { status: 400 | 429 | 503; json: { error: OutsideEventError }; retryAfterSeconds?: number }
  | { status: 401 | 413 }

export interface WebhookDeps {
  companyData: CompanyDataSource
  /** The company of an endpoint by its id (control plane): the request names no company. */
  directory: WebhookEndpointDirectory
  clock: Clock
  ids: IdGenerator
  hmac: HmacSigner
  vault: Pick<BrokerVault, 'status' | 'sealConnector' | 'openConnector'>
  shelf: Pick<PluginShelf, 'find' | 'isStopped'>
  /** The server's public origin (the URL handed to the outside service). */
  publicUrl(): string
  /** Warnings: reason codes and ids only, never a body, header or secret. Default console. */
  log?: Pick<Console, 'warn'>
}

type Connector = { install: PluginInstallRow; manifest: PluginManifest & { calling: NonNullable<PluginManifest['calling']> & { signature: NonNullable<NonNullable<PluginManifest['calling']>['signature']> } } }

const sealContext = (companyId: string, endpointId: string): ConnectorSecretContext => ({ purpose: 'acb-webhook-endpoint', companyId, id: endpointId })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function createWebhooks(deps: WebhookDeps) {
  const { companyData, clock, ids, hmac, vault, shelf } = deps
  const log = deps.log ?? console

  /** The connector the endpoint reads, as installed now: its declaration, whatever its switches say. */
  function connectorOf(companyId: string, pluginId: string, boundTo: string | null): { ok: true; c: Connector } | { ok: false; problem: WebhookEndpointProblem } {
    const install = companyData.forCompany(companyId).plugins.install(pluginId)
    if (!install) return { ok: false, problem: 'connector-missing' }
    const found = shelf.find(companyId, pluginId, install.version)
    if (!found || found.pkg.manifest.role !== 'connector') return { ok: false, problem: 'connector-missing' }
    if (found.fingerprint !== install.fingerprint) return { ok: false, problem: 'package-changed' }
    const manifest = found.pkg.manifest
    const signature = manifest.calling?.signature
    // The one scheme this build verifies; a scheme added later is verified only by code written for it.
    if (!signature || signature.scheme !== CALL_SIGNATURE_SCHEMES[0] || outsideWindowSeconds(signature.maxAge) === null) return { ok: false, problem: 'no-signature' }
    // The secret was made for one outside account: after a new connection it authenticates nothing until renewed.
    if (boundTo !== null && install.connectionId !== boundTo) return { ok: false, problem: 'connection-changed' }
    return { ok: true, c: { install, manifest: manifest as Connector['manifest'] } }
  }

  /** The switches, after the signature: the endpoint, the connector's own, the operator's stop file. */
  async function stopped(row: WebhookEndpointRow, c: Connector): Promise<WebhookEndpointProblem | null> {
    if (!row.enabled) return 'off'
    if (!c.install.enabled) return 'connector-off'
    if (await shelf.isStopped(c.install.pluginId, c.install.version)) return 'connector-stopped'
    return null
  }

  async function problemOf(companyId: string, row: WebhookEndpointRow): Promise<WebhookEndpointProblem | null> {
    if (!vault.status().enabled) return 'vault-off'
    const c = connectorOf(companyId, row.pluginId, row.connectionId)
    if (!c.ok) return c.problem
    if (await openSecret(companyId, row.id) === null) return 'secret-unreadable'
    return stopped(row, c.c)
  }

  /** The endpoint's sealed secret as stored now; null when missing or unreadable. */
  function sealedOf(companyId: string, endpointId: string): SealedSecret | null {
    try {
      return companyData.forCompany(companyId).webhooks.sealedSecret(endpointId)
    } catch {
      return null
    }
  }

  /** The endpoint's secret, opened from the vault; null when the row or its seal is unreadable. Never logged. */
  async function openSecret(companyId: string, endpointId: string, sealed = sealedOf(companyId, endpointId)): Promise<string | null> {
    try {
      return sealed ? await vault.openConnector(sealContext(companyId, endpointId), sealed) : null
    } catch {
      return null
    }
  }

  const urlOf = (endpointId: string) => `${deps.publicUrl().replace(/\/+$/, '')}/api/webhooks/${encodeURIComponent(endpointId)}`
  const newEndpointId = () => `wh_${Buffer.from(ids.newToken(), 'hex').toString('base64url')}`

  async function viewOf(companyId: string, row: WebhookEndpointRow): Promise<WebhookEndpointView> {
    const install = companyData.forCompany(companyId).plugins.install(row.pluginId)
    const manifest = install ? shelf.find(companyId, row.pluginId, install.version)?.pkg.manifest : undefined
    return {
      id: row.id, pluginId: row.pluginId, label: manifest ? outsideName(manifest) : row.pluginId, url: urlOf(row.id),
      enabled: row.enabled, problem: await problemOf(companyId, row), eventTypes: Object.keys(manifest?.events ?? {}),
      createdAt: row.createdAt, createdBy: row.createdBy, secretSetAt: row.secretSetAt, secretSetBy: row.secretSetBy,
      updatedAt: row.updatedAt, updatedBy: row.updatedBy,
    }
  }

  const stop = (): OutsideReceiveAnswer => ({ status: 503, json: { error: 'STOPPED' }, retryAfterSeconds: RETRY_AFTER_STOPPED_SECONDS })

  return {
    /**
     * One delivery from outside. `header` reads a request header by name (any case); `rawBody` is the body exactly
     * as received (the signature covers it). Never logs or keeps the body, a header or the secret.
     */
    async receive(endpointId: string, header: (name: string) => string | undefined, rawBody: string): Promise<OutsideReceiveAnswer> {
      // One shape of refusal for an unknown endpoint, a wrong signature or another company's: the empty 401, after the
      // same kind of work (an HMAC over the body), so neither the answer nor much of its time tells them apart.
      const refused = (): OutsideReceiveAnswer => {
        hmac.same(hmac.sha256Hex(NO_ENDPOINT_KEY, rawBody), OUTSIDE_SIGNATURE_PREFIX)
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
      const signature = c.manifest.calling.signature
      const timestamp = header(signature.timestampHeader)
      const given = header(signature.header)
      const windowSeconds = outsideWindowSeconds(signature.maxAge) as number
      if (!outsideSignatureHeadersOk(timestamp, given) || !outsideTimestampFresh(timestamp as string, clock.nowMs(), windowSeconds)) return { status: 401 }
      const sealedSeen = sealedOf(companyId, row.id)
      const secret = await openSecret(companyId, row.id, sealedSeen)
      if (secret === null || sealedSeen === null) return { status: 401 }
      const expected = `${OUTSIDE_SIGNATURE_PREFIX}${hmac.sha256Hex(secret, outsideSignedText(timestamp as string, rawBody))}`
      if (!hmac.same(expected, given as string)) return { status: 401 }

      // Signed by the endpoint's own secret: from here the answers may say why.
      const off = await stopped(row, c)
      if (off) return stop()

      let parsed: unknown
      try { parsed = JSON.parse(rawBody) } catch { return { status: 400, json: { error: 'BAD_ENVELOPE' } } }
      const declared: Record<string, string[]> = {}
      for (const [name, e] of Object.entries(c.manifest.events ?? {})) declared[name] = Object.keys(e.fields)
      const read = readOutsideEnvelope(parsed, declared)
      if (!read.ok) return { status: 400, json: { error: read.error } }

      // After the last await: read again what was decided on, in the same synchronous stretch as the write, so a stop
      // or a new secret made while this delivery waited wins (server.md: a stop always wins).
      const rowNow = store.endpoint(row.id)
      if (!rowNow || sealedOf(companyId, row.id)?.ciphertext !== sealedSeen.ciphertext || rowNow.connectionId !== row.connectionId) return { status: 401 }
      const installNow = companyData.forCompany(companyId).plugins.install(c.install.pluginId)
      if (!rowNow.enabled || !installNow || !installNow.enabled || installNow.version !== c.install.version
        || installNow.fingerprint !== c.install.fingerprint || installNow.connectionId !== row.connectionId) return stop()

      const nowMs = clock.nowMs()
      const iso = (ms: number) => new Date(ms).toISOString()
      const taken = store.take({
        id: ids.newId(), pluginId: c.install.pluginId, connectionId: row.connectionId, endpointId: row.id,
        externalId: read.event.externalId, type: read.event.type, occurredAt: read.event.occurredAt, receivedAt: iso(nowMs),
        fields: JSON.stringify(read.event.fields),
      }, {
        minuteFrom: iso(nowMs - 60_000), perMinute: OUTSIDE_PER_MINUTE,
        dayFrom: iso(nowMs - 24 * 3_600_000), perDay: OUTSIDE_PER_DAY,
        keepFrom: iso(nowMs - OUTSIDE_KEEP_DAYS * 24 * 3_600_000),
      })
      if (taken === 'over-limit') {
        log.warn(`[webhooks] over the limit company=${companyId} endpoint=${row.id}`)
        return { status: 429, json: { error: 'OVER_LIMIT' }, retryAfterSeconds: RETRY_AFTER_LIMIT_SECONDS }
      }
      return taken === 'duplicate' ? { status: 200, json: { ok: true, duplicate: true } } : { status: 200, json: { ok: true } }
    },

    /** The company's endpoints and its newest events (owners and admins). */
    async list(member: Member): Promise<Outcome<WebhookEndpointsAnswer>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      const store = companyData.forCompany(member.companyId).webhooks
      const endpoints = await Promise.all(store.endpoints().map(r => viewOf(member.companyId, r)))
      const events: OutsideEventView[] = store.recentEvents(RECENT_EVENTS).map(e => ({
        id: e.id, pluginId: e.pluginId, endpointId: e.endpointId, externalId: e.externalId, type: e.type,
        occurredAt: e.occurredAt, receivedAt: e.receivedAt, fields: JSON.parse(e.fields) as OutsideEventView['fields'],
      }))
      return ok({ endpoints, events })
    },

    /** A new endpoint for a connector whose declaration has a signature; its secret is answered this once. */
    async create(member: Member, body: unknown): Promise<Outcome<WebhookEndpointCreated>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      if (!isObj(body) || typeof body.pluginId !== 'string' || body.pluginId.length === 0 || body.pluginId.length > PLUGIN_ID_MAX) {
        return refuse('bad-request', 'Body: { pluginId }')
      }
      const pluginId = body.pluginId
      if (!vault.status().enabled) return refuse('unavailable', '鍵の金庫が使えないため、受け口を作れません', { code: 'BROKER_OFF' })
      const c = connectorOf(member.companyId, pluginId, null)
      if (!c.ok) return refuse('conflict', 'このつなぎ先は、外からの知らせを受け取れません（署名のやり方が宣言されていません）', { code: 'WEBHOOK_NOT_POSSIBLE', problem: c.problem })
      const store = companyData.forCompany(member.companyId).webhooks
      if (store.byPlugin(pluginId)) return refuse('conflict', 'このつなぎ先の受け口は、もうあります', { code: 'WEBHOOK_ENDPOINT_EXISTS' })
      const at = clock.now()
      const row: WebhookEndpointRow = {
        id: newEndpointId(), pluginId, connectionId: c.c.install.connectionId, enabled: true, createdAt: at, createdBy: member.userId,
        secretSetAt: at, secretSetBy: member.userId, updatedAt: at, updatedBy: member.userId,
      }
      const secret = ids.newToken()
      const sealed = await vault.sealConnector(sealContext(member.companyId, row.id), secret)
      if (!store.add(row, sealed)) return refuse('conflict', 'このつなぎ先の受け口は、もうあります', { code: 'WEBHOOK_ENDPOINT_EXISTS' })
      return ok({ endpoint: await viewOf(member.companyId, row), secret })
    },

    /** A new secret for the endpoint, answered this once; the old one stops at once. */
    async rotateSecret(member: Member, endpointId: string): Promise<Outcome<WebhookEndpointCreated>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      const store = companyData.forCompany(member.companyId).webhooks
      const row = ENDPOINT_ID_RE.test(endpointId) ? store.endpoint(endpointId) : null
      if (!row) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      if (!vault.status().enabled) return refuse('unavailable', '鍵の金庫が使えないため、秘密を作り直せません', { code: 'BROKER_OFF' })
      const secret = ids.newToken()
      const sealed = await vault.sealConnector(sealContext(member.companyId, row.id), secret)
      const at = clock.now()
      // The new secret is for the connector's connection of now (after a new connection, the explicit renewal).
      const connectionId = companyData.forCompany(member.companyId).plugins.install(row.pluginId)?.connectionId ?? row.connectionId
      if (!store.replaceSecret(row.id, sealed, connectionId, at, member.userId)) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      return ok({ endpoint: await viewOf(member.companyId, store.endpoint(row.id) as WebhookEndpointRow), secret })
    },

    /** The endpoint's own switch: off, nothing more is taken from the next delivery on. */
    async setEnabled(member: Member, endpointId: string, body: unknown): Promise<Outcome<WebhookEndpointView>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      if (!isObj(body) || typeof body.enabled !== 'boolean') return refuse('bad-request', 'Body: { enabled: boolean }')
      const store = companyData.forCompany(member.companyId).webhooks
      if (!ENDPOINT_ID_RE.test(endpointId) || !store.setEnabled(endpointId, body.enabled, clock.now(), member.userId)) {
        return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      }
      return ok(await viewOf(member.companyId, store.endpoint(endpointId) as WebhookEndpointRow))
    },
  }
}

export type Webhooks = ReturnType<typeof createWebhooks>
