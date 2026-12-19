/**
 * The owner's rule 「5人未満の数は出さない」 lives once, in `shared/core/small-group-floor.ts`, and every reader of
 * member-counted figures obeys that one copy (CLAUDE.md "shared/core"; `shared-core.md`).
 *
 * Guard: with the floor moved to 3 here (the module mocked), 気づきの数 (`services/insights.ts` `counts`) and
 * とまりの数 (`services/tomari-counts.ts` `counts`, through `shownTomariFigures`) show a figure from 3 members and
 * hide one from 2, and both answers say 3. A reader that keeps a number of its own (`members < 5`, a local
 * constant) fails here; the real floor's 4-vs-5 boundary is pinned by insights-service.test.ts and
 * tomari-counts-service.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { createInsightService } from '../../src/services/insights'
import { createTomariCountService } from '../../src/services/tomari-counts'
import type { Member } from '../../src/services/access'
import { DEFAULT_TASK_SETTINGS } from '../../../shared/core/task-settings'

vi.mock('../../../shared/core/small-group-floor', () => ({
  SMALL_GROUP_FLOOR: 3,
  fromEnoughMembers: (members: number) => members >= 3,
}))

const TS = '2026-11-01T00:00:00.000Z'
const OWNER: Member = { companyId: 'a', userId: 'u-owner', role: 'owner' }
// Monday 2026-11-16, 10:00 in Japan: 気づきの数 answers days up to 11-15, とまりの数 up to 11-12.
const NOW = Date.parse('2026-11-16T10:00:00+09:00')
const clock = { now: () => new Date(NOW).toISOString(), nowMs: () => NOW }

function world() {
  const conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  return { conn, companyData: sqliteCompanyData(conn) }
}

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

describe('one floor for every member-counted figure (moved to 3 in this file)', () => {
  it('気づきの数 shows a figure from 3 members, hides one from 2, and says 3', () => {
    const { conn, companyData } = world()
    const insert = conn.prepare("INSERT INTO insight_daily_counts (company_id, day, kind, event, count, members) VALUES ('a', '2026-11-15', 'reply_overdue', ?, ?, ?)")
    insert.run('surfaced', 7, 3)
    insert.run('acted', 2, 2)
    const insights = createInsightService({
      companyData, clock,
      insightsOn: () => true,
      settingsOf: () => DEFAULT_TASK_SETTINGS,
      timeZoneOf: () => 'Asia/Tokyo',
      absentToday: () => false,
      typeOff: () => false,
      namesOf: () => ({}),
    })
    const answer = ok(insights.counts(OWNER))
    expect(answer.minMembers).toBe(3)
    expect(answer.rows).toEqual([{ day: '2026-11-15', kind: 'reply_overdue', surfaced: 7, acted: null, snoozed: null, dismissed: null }])
  })

  it('とまりの数 shows a figure from 3 members, hides one from 2 (and its family), and says 3', () => {
    const { conn, companyData } = world()
    const insert = conn.prepare("INSERT INTO tomari_daily_counts (company_id, day, metric, count, members) VALUES ('a', '2026-11-12', ?, ?, ?)")
    insert.run('reported', 3, 3)
    insert.run('ai_tokens_k', 40, 3)
    insert.run('stale_shown', 4, 3)
    insert.run('stale_opened', 1, 2)
    const tomari = createTomariCountService({ companyData, clock, countsTaken: () => true, timeZoneOf: () => 'Asia/Tokyo' })
    const answer = ok(tomari.counts(OWNER))
    expect(answer.minMembers).toBe(3)
    expect(answer.rows).toEqual([{ day: '2026-11-12', reported: 3, counts: { ai_tokens_k: 40 } }])
  })
})
