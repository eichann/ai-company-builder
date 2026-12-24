/**
 * Wire shapes of webhooks' admin API (`.claude/rules/webhooks.md`, PR 1: events are stored and shown to owners and
 * admins only; nothing runs on them yet). The counterpart's side (the envelope, the signature, the answers) is
 * `shared/core/outside-events.ts`.
 *
 *   GET  /api/companies/:id/webhook-endpoints[?eventId=…|?before=<receivedAt>~<id>]  → WebhookEndpointsAnswer
 *   POST /api/companies/:id/webhook-endpoints                  { pluginId }          → WebhookEndpointCreated (the secret, this once)
 *   POST /api/companies/:id/webhook-endpoints/:endpointId/secret { secretVersion }   → WebhookEndpointCreated
 *        a normal rotation: a new secret; the one before keeps signing for `WEBHOOK_ROTATION_GRACE_HOURS`
 *   POST /api/companies/:id/webhook-endpoints/:endpointId/revoke { secretVersion }   → WebhookEndpointCreated
 *        an emergency: a new secret; the one before stops at once
 *   PUT  /api/companies/:id/webhook-endpoints/:endpointId/enabled { enabled }        → WebhookEndpointView
 *
 * A new secret also binds the endpoint to the connector's connection of now. A `secretVersion` that is not the
 * current one is refused (409 `WEBHOOK_SECRET_CHANGED`): two people rotating at once cannot both believe their secret.
 * Owners and admins only (members 403, non-members 404). Only create / rotate / revoke answer a secret.
 */

/** Why an endpoint cannot take events now (null: it can). */
export type WebhookEndpointProblem =
  | 'off'
  | 'connector-missing'
  | 'connector-off'
  | 'connector-stopped'
  | 'package-changed'
  /** The connector does not declare the Standard Webhooks signature, or an event field without its shape. */
  | 'no-signature'
  /** The connector now talks to another outside account than the secret was made for: make a new secret. */
  | 'connection-changed'
  /** The stored secret no longer opens (e.g. the vault's key changed): make a new secret. */
  | 'secret-unreadable'
  | 'vault-off'
  /** The vault cannot be used for the moment: nothing is wrong with the secret, and the sender is told to try again. */
  | 'vault-unavailable'

export interface WebhookEndpointView {
  id: string
  /** The connector plugin whose declaration (`signature`, `events`) the endpoint reads. */
  pluginId: string
  /** The outside system's display name (the declaration's label). */
  label: string
  /** The URL the outside service sends to. */
  url: string
  enabled: boolean
  problem: WebhookEndpointProblem | null
  /** The event types the declaration names. */
  eventTypes: string[]
  /** The version a rotation or revocation names (`secretVersion`). */
  secretVersion: number
  /** Until when the secret before the last rotation still signs; null: only the current one. */
  previousValidUntil: string | null
  /** When it last took an event (a test included); null: never, or longer ago than kept. */
  lastReceivedAt: string | null
  /** Signed events of a type the declaration does not name (accepted, not used, not kept): how many, the last type name. */
  ignored: { count: number; lastType: string | null; lastAt: string | null } | null
  createdAt: string
  createdBy: string
  secretSetAt: string
  secretSetBy: string
  updatedAt: string
  updatedBy: string
}

export interface OutsideEventView {
  id: string
  pluginId: string
  /** Null: not through an endpoint (the server's own polling, later). */
  endpointId: string | null
  externalId: string
  type: string
  /** A signed test: kept and shown, never routed. */
  test: boolean
  envelopeVersion: number
  /** The package it was received under. */
  pluginVersion: string
  occurredAt: string
  receivedAt: string
  /** The declared fields only, each of its declared shape (ids, codes, numbers, dates; never a body). */
  fields: Record<string, string | number | boolean | null>
  /** `received` (waiting), `routed` (to a work), `unroutable` (additive: absent from an older server). */
  state?: string
  /** The work it went to, when routed. */
  routedWorkId?: string | null
}

export interface WebhookEndpointsAnswer {
  endpoints: WebhookEndpointView[]
  /** Newest first: 50 of them, the ones with `?eventId`, or those before `?before`. */
  events: OutsideEventView[]
  /** Pass as `?before=` for the next page; null: no more. */
  nextBefore: string | null
}

export interface WebhookEndpointCreated {
  endpoint: WebhookEndpointView
  /** `whsec_…`, shown this once: put it in the outside service's vault. ACB keeps it only sealed. */
  secret: string
}
