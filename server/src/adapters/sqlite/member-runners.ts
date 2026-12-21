/**
 * SQLite storage of the members' runner numbers and the removals (ports/member-runners.ts). The marks belong to no company:
 * the statements on them name none.
 */
import type Database from 'better-sqlite3'
import type { MemberRunnerRepository } from '../../ports/member-runners'

export function sqliteMemberRunners(conn: Database.Database): MemberRunnerRepository {
  const numberOf = (companyId: string, userId: string) =>
    (conn.prepare('SELECT runner_id FROM ai_cloud_member_runners WHERE company_id = ? AND user_id = ?').get(companyId, userId) as { runner_id: string } | undefined)?.runner_id ?? null
  return {
    numberOf,
    numberFor(companyId, userId, fresh, at) {
      conn.prepare('INSERT INTO ai_cloud_member_runners (company_id, user_id, runner_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (company_id, user_id) DO NOTHING').run(companyId, userId, fresh, at)
      return numberOf(companyId, userId) as string
    },
    disconnect: conn.transaction((companyId: string, userId: string) => {
      const runnerId = numberOf(companyId, userId)
      if (runnerId === null) return null
      conn.prepare('INSERT INTO ai_cloud_member_disconnects (company_id, user_id, runner_id) VALUES (?, ?, ?)').run(companyId, userId, runnerId)
      conn.prepare('DELETE FROM ai_cloud_member_runners WHERE company_id = ? AND user_id = ?').run(companyId, userId)
      return runnerId
    }),
    removing: (companyId, userId) => conn.prepare('SELECT 1 FROM ai_cloud_member_disconnects WHERE company_id = ? AND user_id = ?').get(companyId, userId) !== undefined,
    removed: runnerId => conn.prepare('SELECT 1 FROM ai_cloud_runner_removals WHERE runner_id = ?').get(runnerId) !== undefined,
    toRemove: limit => (conn.prepare('SELECT runner_id FROM ai_cloud_runner_removals WHERE confirmed_at IS NULL ORDER BY asked_at IS NOT NULL, asked_at, runner_id LIMIT ?')
      .all(limit) as Array<{ runner_id: string }>).map(r => r.runner_id),
    asked(runnerId, at) { conn.prepare('UPDATE ai_cloud_runner_removals SET asked_at = ? WHERE runner_id = ?').run(at, runnerId) },
    confirmed: conn.transaction((runnerId: string, at: string) => {
      conn.prepare('UPDATE ai_cloud_runner_removals SET confirmed_at = ? WHERE runner_id = ? AND confirmed_at IS NULL').run(at, runnerId)
      conn.prepare('DELETE FROM ai_cloud_member_disconnects WHERE runner_id = ?').run(runnerId)
    }),
    waiting() {
      const r = conn.prepare('SELECT COUNT(*) AS n, MIN(marked_at) AS oldest FROM ai_cloud_runner_removals WHERE confirmed_at IS NULL').get() as { n: number; oldest: string | null }
      const told = conn.prepare('SELECT MAX(warned_at) AS at FROM ai_cloud_runner_removals').get() as { at: string | null }
      return { count: r.n, oldestMarkedAt: r.oldest, lastWarnedAt: told.at }
    },
    warned(at) { conn.prepare('UPDATE ai_cloud_runner_removals SET warned_at = ? WHERE confirmed_at IS NULL').run(at) },
  }
}
