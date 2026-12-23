/**
 * SQLite storage of webhooks (ports/webhooks.ts, db/schema/webhooks.ts). The repository is limited to one company:
 * every statement binds `company_id = ?`. Two control-plane pieces stand apart: the endpoint → company lookup (the
 * request names no company) and the operator's KEK re-wrap of every sealed secret.
 */
import type Database from 'better-sqlite3'
import type {
  OutsideEventRow, WebhookEndpointDirectory, WebhookEndpointRow, WebhookRepository, WebhookSecretRewrap,
} from '../../ports/webhooks'
import type { SealedSecret } from '../../ports/secret-cipher'

interface EndpointDbRow {
  id: string; plugin_id: string; connection_id: string; enabled: number; secret_version: number; previous_valid_until: string | null
  ignored_count: number; ignored_last_type: string | null; ignored_last_at: string | null
  created_at: string; created_by: string; secret_set_at: string; secret_set_by: string; updated_at: string; updated_by: string
}
interface EventDbRow {
  id: string; plugin_id: string; plugin_version: string; plugin_fingerprint: string; connection_id: string; endpoint_id: string | null
  external_id: string; envelope_version: number; type: string; occurred_at: string; received_at: string; fields: string
  state: string; routed_work_id: string | null
}

const ENDPOINT_COLUMNS = 'id, plugin_id, connection_id, enabled, secret_version, previous_valid_until, ignored_count, ignored_last_type, ignored_last_at, created_at, created_by, secret_set_at, secret_set_by, updated_at, updated_by'
const EVENT_COLUMNS = 'id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id, envelope_version, type, occurred_at, received_at, fields, state, routed_work_id'
const endpointOf = (r: EndpointDbRow): WebhookEndpointRow => ({
  id: r.id, pluginId: r.plugin_id, connectionId: r.connection_id, enabled: r.enabled === 1, secretVersion: r.secret_version,
  previousValidUntil: r.previous_valid_until, ignoredCount: r.ignored_count, ignoredLastType: r.ignored_last_type, ignoredLastAt: r.ignored_last_at,
  createdAt: r.created_at, createdBy: r.created_by,
  secretSetAt: r.secret_set_at, secretSetBy: r.secret_set_by, updatedAt: r.updated_at, updatedBy: r.updated_by,
})
const eventOf = (r: EventDbRow): OutsideEventRow => ({
  id: r.id, pluginId: r.plugin_id, pluginVersion: r.plugin_version, pluginFingerprint: r.plugin_fingerprint, connectionId: r.connection_id,
  endpointId: r.endpoint_id, externalId: r.external_id, envelopeVersion: r.envelope_version, type: r.type, occurredAt: r.occurred_at,
  receivedAt: r.received_at, fields: r.fields, state: r.state, routedWorkId: r.routed_work_id,
})
const sealedText = (s: SealedSecret) => JSON.stringify(s)
const sealedOf = (s: string | null): SealedSecret | null => (s === null ? null : JSON.parse(s) as SealedSecret)

export function sqliteWebhookRepository(conn: Database.Database, companyId: string): WebhookRepository {
  return {
    endpoints() {
      return (conn.prepare(`SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints WHERE company_id = ? ORDER BY created_at, id`)
        .all(companyId) as EndpointDbRow[]).map(endpointOf)
    },
    endpoint(id) {
      const r = conn.prepare(`SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints WHERE company_id = ? AND id = ?`).get(companyId, id) as EndpointDbRow | undefined
      return r ? endpointOf(r) : null
    },
    byPlugin(pluginId) {
      const r = conn.prepare(`SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints WHERE company_id = ? AND plugin_id = ?`).get(companyId, pluginId) as EndpointDbRow | undefined
      return r ? endpointOf(r) : null
    },
    secrets(id) {
      const r = conn.prepare(`SELECT secret_sealed, previous_secret_sealed, previous_valid_until, secret_version FROM webhook_endpoints
          WHERE company_id = ? AND id = ?`).get(companyId, id) as
        { secret_sealed: string; previous_secret_sealed: string | null; previous_valid_until: string | null; secret_version: number } | undefined
      if (!r) return null
      return { current: JSON.parse(r.secret_sealed) as SealedSecret, previous: sealedOf(r.previous_secret_sealed), previousValidUntil: r.previous_valid_until, version: r.secret_version }
    },
    add(row, secret) {
      return conn.prepare(`INSERT INTO webhook_endpoints (id, company_id, plugin_id, connection_id, secret_sealed, secret_version, secret_set_at, secret_set_by,
          enabled, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
        .run(row.id, companyId, row.pluginId, row.connectionId, sealedText(secret), row.secretVersion, row.secretSetAt, row.secretSetBy,
          row.enabled ? 1 : 0, row.createdAt, row.createdBy, row.updatedAt, row.updatedBy).changes === 1
    },
    changeSecret(id, c) {
      return conn.prepare(`UPDATE webhook_endpoints SET secret_sealed = ?, previous_secret_sealed = ?, previous_valid_until = ?, connection_id = ?,
          secret_version = secret_version + 1, secret_set_at = ?, secret_set_by = ?, updated_at = ?, updated_by = ?
          WHERE company_id = ? AND id = ? AND secret_version = ?`)
        .run(sealedText(c.current), c.previous ? sealedText(c.previous) : null, c.previous ? c.previousValidUntil : null, c.connectionId,
          c.at, c.by, c.at, c.by, companyId, id, c.expectedVersion).changes === 1
    },
    countIgnored(id, type, at) {
      conn.prepare('UPDATE webhook_endpoints SET ignored_count = ignored_count + 1, ignored_last_type = ?, ignored_last_at = ? WHERE company_id = ? AND id = ?')
        .run(type, at, companyId, id)
    },
    setEnabled(id, enabled, at, by) {
      return conn.prepare('UPDATE webhook_endpoints SET enabled = ?, updated_at = ?, updated_by = ? WHERE company_id = ? AND id = ?')
        .run(enabled ? 1 : 0, at, by, companyId, id).changes === 1
    },
    take(event, limits) {
      return conn.transaction(() => {
        const seen = conn.prepare(`SELECT 1 FROM outside_events WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND external_id = ?`)
          .get(companyId, event.pluginId, event.connectionId, event.externalId)
        if (seen) return 'duplicate' as const
        const minute = (conn.prepare('SELECT COUNT(*) AS n FROM outside_events WHERE company_id = ? AND endpoint_id IS ? AND received_at >= ?')
          .get(companyId, event.endpointId, limits.minuteFrom) as { n: number }).n
        const day = (conn.prepare('SELECT COUNT(*) AS n FROM outside_events WHERE company_id = ? AND received_at >= ?')
          .get(companyId, limits.dayFrom) as { n: number }).n
        if (minute >= limits.perMinute || day >= limits.perDay) return 'over-limit' as const
        const changes = conn.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id,
            external_id, envelope_version, type, occurred_at, received_at, fields, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received') ON CONFLICT DO NOTHING`)
          .run(event.id, companyId, event.pluginId, event.pluginVersion, event.pluginFingerprint, event.connectionId, event.endpointId,
            event.externalId, event.envelopeVersion, event.type, event.occurredAt, event.receivedAt, event.fields).changes
        return changes === 1 ? 'taken' as const : 'duplicate' as const
      })()
    },
    expire(before) {
      // Never an event whose work is not settled (outside-works.md): it stays while its work is open, stopped or waits for a person.
      // Nor one still waiting for an enabled route (the day's cap, outside-works.md): waiting is never dropped.
      return conn.prepare(`DELETE FROM outside_events WHERE company_id = ? AND received_at < ? AND NOT (routed_work_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM outside_works w WHERE w.company_id = ? AND w.id = outside_events.routed_work_id AND w.state IN ('open', 'stopped', 'needs_person')))
          AND NOT (state = 'received' AND EXISTS (SELECT 1 FROM outside_work_routes r WHERE r.company_id = ? AND r.enabled = 1 AND r.connector_id = outside_events.plugin_id
            AND r.enabled_at < outside_events.received_at AND outside_events.type IN (SELECT value FROM json_each(r.start_on))))`)
        .run(companyId, before, companyId, companyId).changes
    },
    markRouted(eventId, workId) {
      return conn.prepare(`UPDATE outside_events SET state = 'routed', routed_work_id = ? WHERE company_id = ? AND id = ? AND state = 'received'`)
        .run(workId, companyId, eventId).changes === 1
    },
    markBeforeStart(connectorId, types, enabledAt) {
      if (types.length === 0) return 0
      return conn.prepare(`UPDATE outside_events SET state = 'before-start' WHERE company_id = ? AND plugin_id = ? AND state = 'received'
          AND received_at > ? AND occurred_at < ? AND type IN (SELECT value FROM json_each(?))`)
        .run(companyId, connectorId, enabledAt, enabledAt, JSON.stringify(types)).changes
    },
    markUnroutable(eventId) {
      conn.prepare(`UPDATE outside_events SET state = 'unroutable' WHERE company_id = ? AND id = ? AND state = 'received'`).run(companyId, eventId)
    },
    events(page) {
      const plugin = page.pluginId ?? null
      if (page.externalId !== undefined) {
        return (conn.prepare(`SELECT ${EVENT_COLUMNS} FROM outside_events WHERE company_id = ? AND external_id = ? AND (? IS NULL OR plugin_id = ?)
            ORDER BY received_at DESC, id DESC LIMIT ?`).all(companyId, page.externalId, plugin, plugin, page.limit) as EventDbRow[]).map(eventOf)
      }
      if (page.before) {
        return (conn.prepare(`SELECT ${EVENT_COLUMNS} FROM outside_events WHERE company_id = ? AND (? IS NULL OR plugin_id = ?)
            AND (received_at < ? OR (received_at = ? AND id < ?))
            ORDER BY received_at DESC, id DESC LIMIT ?`).all(companyId, plugin, plugin, page.before.receivedAt, page.before.receivedAt, page.before.id, page.limit) as EventDbRow[]).map(eventOf)
      }
      return (conn.prepare(`SELECT ${EVENT_COLUMNS} FROM outside_events WHERE company_id = ? AND (? IS NULL OR plugin_id = ?) ORDER BY received_at DESC, id DESC LIMIT ?`)
        .all(companyId, plugin, plugin, page.limit) as EventDbRow[]).map(eventOf)
    },
    pollCursor(pluginId, connectionId, poll) {
      const r = conn.prepare('SELECT cursor FROM outside_poll_cursors WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND poll = ?')
        .get(companyId, pluginId, connectionId, poll) as { cursor: string } | undefined
      return r?.cursor ?? null
    },
    pollRun(pluginId, connectionId, poll) {
      const r = conn.prepare('SELECT polled_at AS polledAt, ended FROM outside_poll_runs WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND poll = ?')
        .get(companyId, pluginId, connectionId, poll) as { polledAt: string; ended: string } | undefined
      return r ?? null
    },
    pollFailing(pluginId, connectionId) {
      return conn.prepare(`SELECT 1 FROM outside_poll_runs WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND ended IN ('failed', 'cursor-expired') LIMIT 1`)
        .get(companyId, pluginId, connectionId) !== undefined
    },
    setPollRun(pluginId, connectionId, poll, at, ended) {
      conn.prepare(`INSERT INTO outside_poll_runs (company_id, plugin_id, connection_id, poll, polled_at, ended) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(company_id, plugin_id, connection_id, poll) DO UPDATE SET polled_at = excluded.polled_at, ended = excluded.ended`)
        .run(companyId, pluginId, connectionId, poll, at, ended)
    },
    setPollCursor(pluginId, connectionId, poll, cursor, at) {
      conn.prepare(`INSERT INTO outside_poll_cursors (company_id, plugin_id, connection_id, poll, cursor, updated_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(company_id, plugin_id, connection_id, poll) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`)
        .run(companyId, pluginId, connectionId, poll, cursor, at)
    },
    lastReceived() {
      const rows = conn.prepare(`SELECT endpoint_id, MAX(received_at) AS at FROM outside_events WHERE company_id = ? AND endpoint_id IS NOT NULL GROUP BY endpoint_id`)
        .all(companyId) as Array<{ endpoint_id: string; at: string }>
      return Object.fromEntries(rows.map(r => [r.endpoint_id, r.at]))
    },
  }
}

/** The company of a webhook endpoint by its id (the control plane: the request names no company). */
export function sqliteWebhookEndpointDirectory(conn: Database.Database): WebhookEndpointDirectory {
  return {
    companyOf(endpointId) {
      const r = conn.prepare('SELECT company_id FROM webhook_endpoints WHERE id = ?').get(endpointId) as { company_id: string } | undefined
      return r?.company_id ?? null
    },
  }
}

/** Every sealed webhook secret, for the operator's re-wrap under a new KEK (the control plane, like broker keys'). */
export function sqliteWebhookSecretRewrap(conn: Database.Database): WebhookSecretRewrap {
  return {
    all() {
      const rows = conn.prepare('SELECT company_id, id, secret_sealed, previous_secret_sealed FROM webhook_endpoints')
        .all() as Array<{ company_id: string; id: string; secret_sealed: string; previous_secret_sealed: string | null }>
      return rows.flatMap(r => [
        { companyId: r.company_id, endpointId: r.id, which: 'current' as const, sealed: JSON.parse(r.secret_sealed) as SealedSecret },
        ...(r.previous_secret_sealed ? [{ companyId: r.company_id, endpointId: r.id, which: 'previous' as const, sealed: JSON.parse(r.previous_secret_sealed) as SealedSecret }] : []),
      ])
    },
    save(companyId, endpointId, which, before, sealed) {
      const sql = which === 'current'
        ? 'UPDATE webhook_endpoints SET secret_sealed = ? WHERE company_id = ? AND id = ? AND secret_sealed = ?'
        : 'UPDATE webhook_endpoints SET previous_secret_sealed = ? WHERE company_id = ? AND id = ? AND previous_secret_sealed = ?'
      return conn.prepare(sql).run(sealedText(sealed), companyId, endpointId, sealedText(before)).changes === 1
    },
  }
}
