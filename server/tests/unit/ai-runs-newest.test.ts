/**
 * `newestRunsOf` (adapters/sqlite/ai-runs.ts): a record's runs newest first. 「確かめて送る」 looks for the member's latest
 * set with it: `runsOf` keeps only the oldest 100, so on a record used for long the newest set would never be found and an
 * old one would be shown instead.
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'

describe('a record\'s runs, newest first', () => {
  it('the newest is found past the first 100', () => {
    const conn = new Database(':memory:')
    initDatabase(conn)
    const TS = '2026-12-01T00:00:00.000Z'
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
    for (let i = 0; i < 120; i++) {
      const at = new Date(Date.parse(TS) + i * 60_000).toISOString()
      conn.prepare(`INSERT INTO ai_runs (company_id, id, subject_kind, record_id, step, user_id, state, generation, device_id, failure_class, retry_at, closed_at, created_at, updated_at)
        VALUES ('a', ?, 'record', 'deal-abc123', 'p__step', 'u-alice', 'done', 1, NULL, NULL, NULL, ?, ?, ?)`).run(`run-${String(i).padStart(3, '0')}`, at, at, at)
    }
    const r = sqliteCompanyData(conn).forCompany('a').aiRuns
    expect(r.runsOf({ kind: 'record', id: 'deal-abc123' }).map(x => x.id)).not.toContain('run-119')
    expect(r.newestRunsOf({ kind: 'record', id: 'deal-abc123' }, 3).map(x => x.id)).toEqual(['run-119', 'run-118', 'run-117'])
  })
})
