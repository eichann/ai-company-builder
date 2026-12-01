/**
 * Wire shapes of webhooks's admin API (`.claude/rules/webhooks.md`, PR 1: events are stored and shown
 * to owners and admins only; nothing runs on them yet). The counterpart's side (the envelope, the signature, the
 * answers) is `shared/core/outside-events.ts`.
 *
 *   GET  /api/companies/:id/webhook-endpoints                        → WebhookEndpointsAnswer
 *   POST /api/companies/:id/webhook-endpoints        { pluginId }    → WebhookEndpointCreated (the secret, this once)
 *   POST /api/companies/:id/webhook-endpoints/:endpointId/secret       → WebhookEndpointCreated (a new secret; the old one stops at once;
 *                                                                     binds the endpoint to the connector's connection of now)
 *   PUT  /api/companies/:id/webhook-endpoints/:endpointId/enabled { enabled } → WebhookEndpointView
 *
 * Owners and admins only (members 403, non-members 404). No answer but the two above ever carries a secret.
 */

/** Why an endpoint cannot take events now (null: it can). */
export type WebhookEndpointProblem =
  | 'off'
  | 'connector-missing'
  | 'connector-off'
  | 'connector-stopped'
  | 'package-changed'
  | 'no-signature'
  /** The connector now talks to another outside account than the secret was made for: make a new secret. */
  | 'connection-changed'
  /** The stored secret no longer opens (e.g. the vault's key changed): make a new secret. */
  | 'secret-unreadable'
  | 'vault-off'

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
  occurredAt: string
  receivedAt: string
  /** The declared fields only (pointers and short values; never a body). */
  fields: Record<string, string | number | boolean | null>
}

export interface WebhookEndpointsAnswer {
  endpoints: WebhookEndpointView[]
  /** The newest events of the company, newest first. */
  events: OutsideEventView[]
}

export interface WebhookEndpointCreated {
  endpoint: WebhookEndpointView
  /** Shown this once: put it in the outside service's vault. ACB keeps it only sealed. */
  secret: string
}
