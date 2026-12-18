/**
 * A small world for 気づき's server tests: one company `a` with the core types, the real engine, work switches and the
 * insight service over an in-memory database, the clock settable. Members are named by `roles`; `readers` and the
 * clock as the tests need. (insights-service.test.ts keeps its own, larger world.)
 */
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, type RecordEngine } from '../../src/services/record-engine'
import { companyNow } from '../../src/services/notifications'
import { createWorkSwitches, type WorkSwitches } from '../../src/services/work-switches'
import { createInsightService, type InsightService } from '../../src/services/insights'
import type { Member } from '../../src/services/access'
import { DEFAULT_TASK_SETTINGS } from '../../../shared/core/task-settings'
import { concernedOver } from './concerned'
import { companyUnlessSaid } from './company-place'

const TS = '2026-11-01T00:00:00.000Z'
export const jst = (local: string) => Date.parse(`${local}:00+09:00`)

export interface InsightsWorld {
  conn: Database.Database
  source: CompanyDataSource
  engine: RecordEngine
  switches: WorkSwitches
  insights: InsightService
  m: (userId: string) => Member
  setNow: (local: string) => void
  /** The member's switch 「気づき」 on. */
  turnOn: (userId: string) => Promise<void>
  /** `by` asks `to` (another person: it waits for 引き受ける); the record id. */
  ask: (title: string, by: string, to: string) => string
}

export function insightsWorld(roles: Record<string, string>, start = '2026-11-02T10:00'): InsightsWorld {
  let nowMs = jst(start)
  const conn = new Database(':memory:')
  initDatabase(conn)
  const source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  for (const [u, role] of Object.entries(roles)) {
    conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, 'a', role, TS, TS)
  }
  const records = source.forCompany('a').records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  const shared = {
    companyData: source, transactions: sqliteTransactions(conn),
    clock: { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '').repeat(2) },
  }
  const roleOf = (_co: string, userId: string) => roles[userId] ?? null
  const engine = createRecordEngine({
    ...shared, concerned: concernedOver(source), files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [], isMember: (co, u) => roleOf(co, u) !== null, roleOf, notify: () => {},
    companyDay: () => ({ now: companyNow(nowMs, 'Asia/Tokyo'), holidays: [] }), autoAccepts: () => false,
  })
  const switches = createWorkSwitches({ ...shared, settingsOf: () => DEFAULT_TASK_SETTINGS })
  const insights = createInsightService({
    ...shared, concerned: concernedOver(source),
    insightsOn: (co, userId) => switches.isOn(co, userId, 'insights'),
    settingsOf: () => DEFAULT_TASK_SETTINGS, timeZoneOf: () => 'Asia/Tokyo',
    absentToday: () => false, typeOff: () => false, namesOf: () => ({}),
  })
  const m = (userId: string): Member => ({ companyId: 'a', userId, role: roles[userId] })
  return {
    conn, source, engine, switches, insights, m,
    setNow: local => { nowMs = jst(local) },
    turnOn: async userId => {
      const on = await switches.set(m(userId), { switch: 'insights', on: true })
      if (!on.ok) throw new Error('switch')
    },
    ask: (title, by, to) => {
      const made = engine.create(m(by), { kind: 'human' }, companyUnlessSaid({ type: 'task', title, fields: { assignee: to } }))
      if (!made.ok) throw new Error(JSON.stringify(made.body))
      return made.value.record.id
    },
  }
}
