/**
 * Webhooks's storage (`.claude/rules/webhooks.md`), behind the company handle (`webhooks`):
 * every method is limited to the handle's company. The signing secret goes in and out only sealed.
 */
import type { SealedSecret } from './secret-cipher'

export interface WebhookEndpointRow {
  id: string
  pluginId: string
  /** The connector's connection the secret was made for (a new secret binds the connection of that moment). */
  connectionId: string
  enabled: boolean
  createdAt: string
  createdBy: string
  secretSetAt: string
  secretSetBy: string
  updatedAt: string
  updatedBy: string
}

export interface OutsideEventRow {
  id: string
  pluginId: string
  connectionId: string
  endpointId: string | null
  externalId: string
  type: string
  occurredAt: string
  receivedAt: string
  /** JSON of the declared fields. */
  fields: string
}

/** What `take` did with one event. */
export type OutsideTakeResult = 'taken' | 'duplicate' | 'over-limit'

export interface OutsideTakeLimits {
  /** Events taken through this endpoint since `minuteFrom` must stay under `perMinute`… */
  minuteFrom: string
  perMinute: number
  /** …and the company's since `dayFrom` under `perDay`. */
  dayFrom: string
  perDay: number
  /** Events received before this are forgotten (in the same transaction). */
  keepFrom: string
}

export interface WebhookRepository {
  endpoints(): WebhookEndpointRow[]
  endpoint(id: string): WebhookEndpointRow | null
  byPlugin(pluginId: string): WebhookEndpointRow | null
  /** The sealed signing secret, for the service to open right before checking a signature. Throws on a corrupt row. */
  sealedSecret(id: string): SealedSecret | null
  /** A new endpoint; false when the plugin already has one (nothing written). */
  add(row: WebhookEndpointRow, secret: SealedSecret): boolean
  /** Replace the secret (the old one no longer opens anything) and bind the endpoint to `connectionId`. False: no such endpoint. */
  replaceSecret(id: string, secret: SealedSecret, connectionId: string, at: string, by: string): boolean
  /** Turn on / off. False: no such endpoint. */
  setEnabled(id: string, enabled: boolean, at: string, by: string): boolean
  /**
   * In one transaction: forget what is older than `keepFrom`; an event already kept (same plugin, connection and
   * outside id) → `duplicate`; over a limit → `over-limit` (nothing written); else it is kept → `taken`.
   */
  take(event: OutsideEventRow, limits: OutsideTakeLimits): OutsideTakeResult
  /** The newest events, newest first. */
  recentEvents(limit: number): OutsideEventRow[]
}

/**
 * The control plane's one lookup (`server.md` "Company handle"): the company a webhook endpoint belongs to, by the
 * endpoint's id — the only thing an outside service's request carries. Everything after it goes through that
 * company's handle.
 */
export interface WebhookEndpointDirectory {
  companyOf(endpointId: string): string | null
}
