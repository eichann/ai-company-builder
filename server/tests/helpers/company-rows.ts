/** A company and its people as rows, for tests about something else than joining a company. */
import type Database from 'better-sqlite3'

export type Role = 'owner' | 'admin' | 'member'

export function addMembers(db: Database.Database, companyId: string, people: Record<string, Role>): void {
  const at = new Date().toISOString()
  for (const [user, role] of Object.entries(people)) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`m-${companyId}-${user}`, user, companyId, role, at, at)
  }
}

/** The company is its first owner's. */
export function addCompany(db: Database.Database, companyId: string, people: Record<string, Role>): void {
  const at = new Date().toISOString()
  const owner = Object.keys(people).find(user => people[user] === 'owner')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(companyId, companyId, companyId, owner, at, at)
  addMembers(db, companyId, people)
}

/** What turning a company's records on leaves behind (services/record-index.ts), without the press. */
export async function turnOnRecords(db: Database.Database, companyId: string): Promise<void> {
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  const at = new Date().toISOString()
  ensureCompanyScope(db, companyId)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(companyId, at, 'x')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(companyId).records, at)
}
