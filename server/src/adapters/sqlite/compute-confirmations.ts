/**
 * 業務の関数's confirmed answers (ports/compute.ts `ComputeConfirmations`, table compute_confirmations in
 * db/schema/plugin-bridge.ts): one insert per confirmation, never updated.
 */
import type Database from 'better-sqlite3'
import type { ComputeConfirmations } from '../../ports/compute'

export function sqliteComputeConfirmations(conn: Database.Database): ComputeConfirmations {
  // Prepared on first use: the composition is built before (and in some tests without) the schema run.
  let insert: Database.Statement | null = null
  return {
    keep: r => {
      insert ??= conn.prepare(`INSERT INTO compute_confirmations (company_id, plugin_id, plugin_version, name, input, answer, user_id, op, target, target_version, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      insert.run(r.companyId, r.pluginId, r.pluginVersion, r.name, r.input, r.answer, r.userId, r.op, r.target, r.targetVersion, r.at)
    },
  }
}
