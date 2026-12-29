/** SQLite storage of what arrived for a plugin's step (ports/step-arrivals.ts), bound to one company. */
import type Database from 'better-sqlite3'
import type { StepArrivalRepository, StepArrivalRow } from '../../ports/step-arrivals'

const COLUMNS = `id, plugin_id AS pluginId, step, kind, source_id AS sourceId, record_id AS recordId, occurred_at AS occurredAt, received_at AS receivedAt,
  state, reason, ended_at AS endedAt`

export function sqliteStepArrivalRepository(conn: Database.Database, companyId: string): StepArrivalRepository {
  return {
    untaken(at, from, since, limit) {
      return conn.prepare(`SELECT e.id, e.occurred_at AS occurredAt, e.received_at AS receivedAt FROM outside_events e
          WHERE e.company_id = ? AND e.received_at >= ? AND e.plugin_id = ? AND e.connection_id = ? AND e.type = ? AND e.occurred_at >= ?
            AND NOT EXISTS (SELECT 1 FROM step_arrivals a WHERE a.company_id = ? AND a.plugin_id = ? AND a.step = ? AND a.kind = 'outside' AND a.source_id = e.id)
          ORDER BY e.received_at, e.id LIMIT ?`)
        .all(companyId, since.received, from.connectorId, from.connectionId, from.event, since.occurred, companyId, at.pluginId, at.step, limit) as Array<{ id: string; occurredAt: string; receivedAt: string }>
    },
    take(r) {
      return conn.prepare(`INSERT INTO step_arrivals (company_id, id, plugin_id, step, kind, source_id, occurred_at, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (company_id, plugin_id, step, kind, source_id) DO NOTHING`)
        .run(companyId, r.id, r.pluginId, r.step, r.kind, r.sourceId, r.occurredAt, r.receivedAt).changes === 1
    },
    takeReply(r, key) {
      // The row first, then the answer's key. A key already taken takes the row it just made back too, so the two never
      // disagree even when the taking stops halfway.
      return conn.transaction(() => {
        const took = conn.prepare(`INSERT INTO step_arrivals (company_id, id, plugin_id, step, kind, source_id, occurred_at, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (company_id, plugin_id, step, kind, source_id) DO NOTHING`)
          .run(companyId, r.id, r.pluginId, r.step, r.kind, r.sourceId, r.occurredAt, r.receivedAt).changes === 1
        if (!took) return false
        const first = conn.prepare('INSERT OR IGNORE INTO step_arrival_replies (company_id, send_id, message_id, arrival_id) VALUES (?, ?, ?, ?)')
          .run(companyId, key.sendId, key.messageId, r.id).changes === 1
        if (first) return true
        conn.prepare('DELETE FROM step_arrivals WHERE company_id = ? AND id = ?').run(companyId, r.id)
        return false
      })()
    },
    taken: a => conn.prepare('SELECT 1 FROM step_arrivals WHERE company_id = ? AND plugin_id = ? AND step = ? AND kind = ? AND source_id = ?')
      .get(companyId, a.pluginId, a.step, a.kind, a.sourceId) !== undefined,
    forgetUnknown: a => conn.transaction(() => {
      // The conditional row delete is one statement, so its race rule is the one it always had; its answer's key goes with it.
      const gone = conn.prepare(`DELETE FROM step_arrivals WHERE company_id = ? AND plugin_id = ? AND step = ? AND kind = ? AND source_id = ? AND state = 'stopped' AND reason = 'STEP_OFF'
          AND NOT EXISTS (SELECT 1 FROM ai_runs r WHERE r.company_id = ? AND r.subject_kind = 'step-arrival' AND r.record_id = step_arrivals.id) RETURNING id`)
        .get(companyId, a.pluginId, a.step, a.kind, a.sourceId, companyId) as { id: string } | undefined
      if (!gone) return false
      conn.prepare('DELETE FROM step_arrival_replies WHERE company_id = ? AND arrival_id = ?').run(companyId, gone.id)
      return true
    })(),
    untake(id) {
      conn.transaction(() => {
        const gone = conn.prepare(`DELETE FROM step_arrivals WHERE company_id = ? AND id = ? AND state = 'waiting'
            AND NOT EXISTS (SELECT 1 FROM ai_runs r WHERE r.company_id = ? AND r.subject_kind = 'step-arrival' AND r.record_id = ?) RETURNING id`)
          .get(companyId, id, companyId, id) as { id: string } | undefined
        if (gone) conn.prepare('DELETE FROM step_arrival_replies WHERE company_id = ? AND arrival_id = ?').run(companyId, id)
      })()
    },
    byId: id => (conn.prepare(`SELECT ${COLUMNS} FROM step_arrivals WHERE company_id = ? AND id = ?`).get(companyId, id) as StepArrivalRow | undefined) ?? null,
    waitingSteps: () => conn.prepare("SELECT DISTINCT plugin_id AS pluginId, step FROM step_arrivals WHERE company_id = ? AND state = 'waiting'")
      .all(companyId) as Array<{ pluginId: string; step: string }>,
    waitingOf: (pluginId, step) => conn.prepare(`SELECT ${COLUMNS} FROM step_arrivals WHERE company_id = ? AND plugin_id = ? AND step = ? AND state = 'waiting' ORDER BY received_at, id`)
      .all(companyId, pluginId, step) as StepArrivalRow[],
    signals(rows) {
      const found = conn.prepare(`SELECT a.id, e.plugin_id AS connectorId, e.connection_id AS connectionId, e.type AS event, e.fields FROM step_arrivals a
          JOIN outside_events e ON e.company_id = a.company_id AND e.id = a.source_id
          WHERE a.company_id = ? AND a.kind = 'outside' AND a.id IN (SELECT value FROM json_each(?))`)
        .all(companyId, JSON.stringify(rows.map(r => r.id))) as Array<{ id: string; connectorId: string; connectionId: string; event: string; fields: string }>
      return new Map(found.map(({ id, fields, ...source }) => [id, { ...source, fields: JSON.parse(fields) as Record<string, unknown> }]))
    },
    newerExists(row, recordId) {
      return conn.prepare(`SELECT 1 FROM step_arrivals WHERE company_id = ? AND record_id = ? AND plugin_id = ? AND step = ? AND kind = ?
          AND (MIN(occurred_at, received_at), received_at, source_id) > (MIN(?, ?), ?, ?) LIMIT 1`)
        .get(companyId, recordId, row.pluginId, row.step, row.kind, row.occurredAt, row.receivedAt, row.receivedAt, row.sourceId) !== undefined
    },
    ofRecord: (at, recordId, limit) => (conn.prepare(`SELECT id FROM step_arrivals WHERE company_id = ? AND record_id = ? AND plugin_id = ? AND step = ?
        ORDER BY received_at DESC, id DESC LIMIT ?`).all(companyId, recordId, at.pluginId, at.step, limit) as Array<{ id: string }>).map(a => a.id),
    about(id, recordId) {
      conn.prepare("UPDATE step_arrivals SET record_id = ? WHERE company_id = ? AND id = ? AND state = 'waiting' AND record_id IS NOT ?").run(recordId, companyId, id, recordId)
    },
    end(id, as, at) {
      return conn.prepare("UPDATE step_arrivals SET state = ?, reason = ?, ended_at = ? WHERE company_id = ? AND id = ? AND state = 'waiting'")
        .run(as.state, as.reason, at, companyId, id).changes === 1
    },
    stoppedCounts: (pluginId, since) => conn.prepare(`SELECT step, reason, COUNT(*) AS count FROM step_arrivals
        WHERE company_id = ? AND plugin_id = ? AND state = 'stopped' AND ended_at >= ? GROUP BY step, reason ORDER BY step, reason`)
      .all(companyId, pluginId, since) as Array<{ step: string; reason: string; count: number }>,
  }
}
