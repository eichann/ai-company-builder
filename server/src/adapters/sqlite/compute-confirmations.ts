/**
 * 業務の関数's confirmed answers (ports/compute.ts `ComputeConfirmations`, table compute_confirmations in
 * db/schema/plugin-bridge.ts): one insert per confirmation, never updated; the same
 * one again (the same person, values, answer and thing written — a repeated approval request) adds nothing.
 */
import type Database from 'better-sqlite3'
import type { ComputeConfirmations } from '../../ports/compute'

export function sqliteComputeConfirmations(conn: Database.Database): ComputeConfirmations {
  // Prepared on first use: the composition is built before (and in some tests without) the schema run.
  let insert: Database.Statement | null = null
  return {
    keep: r => {
      insert ??= conn.prepare(`INSERT INTO compute_confirmations (company_id, plugin_id, plugin_version, name, input, answer, user_id, op, target, target_version, created_at)
        SELECT @companyId, @pluginId, @pluginVersion, @name, @input, @answer, @userId, @op, @target, @targetVersion, @at
        WHERE NOT EXISTS (SELECT 1 FROM compute_confirmations WHERE company_id = @companyId AND target = @target AND target_version IS @targetVersion AND op = @op
          AND plugin_id = @pluginId AND plugin_version = @pluginVersion AND name = @name AND input = @input AND answer = @answer AND user_id = @userId)`)
      insert.run(r)
    },
  }
}
