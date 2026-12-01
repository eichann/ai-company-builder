/**
 * SQLite storage of webhooks (ports/webhooks.ts, db/schema/webhooks.ts), limited to one
 * company: every statement binds `company_id = ?`.
 */
import type Database from 'better-sqlite3'
import type { OutsideEventRow, WebhookEndpointDirectory, WebhookRepository, WebhookEndpointRow } from '../../ports/webhooks'
import type { SealedSecret } from '../../ports/secret-cipher'

interface EndpointDbRow {
  id: string; plugin_id: string; connection_id: string; enabled: number; created_at: string; created_by: string
  secret_set_at: string; secret_set_by: string; updated_at: string; updated_by: string
}
interface EventDbRow {
  id: string; plugin_id: string; connection_id: string; endpoint_id: string | null; external_id: string
  type: string; occurred_at: string; received_at: string; fields: string
}

const ENDPOINT_COLUMNS = 'id, plugin_id, connection_id, enabled, created_at, created_by, secret_set_at, secret_set_by, updated_at, updated_by'
const endpointOf = (r: EndpointDbRow): WebhookEndpointRow => ({
  id: r.id, pluginId: r.plugin_id, connectionId: r.connection_id, enabled: r.enabled === 1, createdAt: r.created_at, createdBy: r.created_by,
  secretSetAt: r.secret_set_at, secretSetBy: r.secret_set_by, updatedAt: r.updated_at, updatedBy: r.updated_by,
})
const eventOf = (r: EventDbRow): OutsideEventRow => ({
  id: r.id, pluginId: r.plugin_id, connectionId: r.connection_id, endpointId: r.endpoint_id, externalId: r.external_id,
  type: r.type, occurredAt: r.occurred_at, receivedAt: r.received_at, fields: r.fields,
})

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
    sealedSecret(id) {
      const r = conn.prepare('SELECT secret_sealed FROM webhook_endpoints WHERE company_id = ? AND id = ?').get(companyId, id) as { secret_sealed: string } | undefined
      return r ? JSON.parse(r.secret_sealed) as SealedSecret : null
    },
    add(row, secret) {
      return conn.prepare(`INSERT INTO webhook_endpoints (id, company_id, plugin_id, connection_id, secret_sealed, secret_set_at, secret_set_by, enabled,
          created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
        .run(row.id, companyId, row.pluginId, row.connectionId, JSON.stringify(secret), row.secretSetAt, row.secretSetBy, row.enabled ? 1 : 0,
          row.createdAt, row.createdBy, row.updatedAt, row.updatedBy).changes === 1
    },
    replaceSecret(id, secret, connectionId, at, by) {
      return conn.prepare(`UPDATE webhook_endpoints SET secret_sealed = ?, connection_id = ?, secret_set_at = ?, secret_set_by = ?, updated_at = ?, updated_by = ?
          WHERE company_id = ? AND id = ?`).run(JSON.stringify(secret), connectionId, at, by, at, by, companyId, id).changes === 1
    },
    setEnabled(id, enabled, at, by) {
      return conn.prepare('UPDATE webhook_endpoints SET enabled = ?, updated_at = ?, updated_by = ? WHERE company_id = ? AND id = ?')
        .run(enabled ? 1 : 0, at, by, companyId, id).changes === 1
    },
    take(event, limits) {
      return conn.transaction(() => {
        conn.prepare('DELETE FROM outside_events WHERE company_id = ? AND received_at < ?').run(companyId, limits.keepFrom)
        const seen = conn.prepare(`SELECT 1 FROM outside_events WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND external_id = ?`)
          .get(companyId, event.pluginId, event.connectionId, event.externalId)
        if (seen) return 'duplicate' as const
        const minute = (conn.prepare('SELECT COUNT(*) AS n FROM outside_events WHERE company_id = ? AND endpoint_id IS ? AND received_at >= ?')
          .get(companyId, event.endpointId, limits.minuteFrom) as { n: number }).n
        const day = (conn.prepare('SELECT COUNT(*) AS n FROM outside_events WHERE company_id = ? AND received_at >= ?')
          .get(companyId, limits.dayFrom) as { n: number }).n
        if (minute >= limits.perMinute || day >= limits.perDay) return 'over-limit' as const
        const changes = conn.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, connection_id, endpoint_id, external_id, type,
            occurred_at, received_at, fields, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received') ON CONFLICT DO NOTHING`)
          .run(event.id, companyId, event.pluginId, event.connectionId, event.endpointId, event.externalId, event.type,
            event.occurredAt, event.receivedAt, event.fields).changes
        return changes === 1 ? 'taken' as const : 'duplicate' as const
      })()
    },
    recentEvents(limit) {
      return (conn.prepare(`SELECT id, plugin_id, connection_id, endpoint_id, external_id, type, occurred_at, received_at, fields
          FROM outside_events WHERE company_id = ? ORDER BY received_at DESC, id DESC LIMIT ?`).all(companyId, limit) as EventDbRow[]).map(eventOf)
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
