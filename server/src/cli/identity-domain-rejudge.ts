/**
 * What would change if today's domain-only merges of 相手 were judged by the
 * planned rule (a domain alone → a candidate, not a merge; ontology revision
 * 2026-12-12 §3 A, `.claude/rules/identity.md` "Not yet") — a read for the
 * owner / operator, outside the product. **Changes nothing**: the database is
 * opened read-only (no migration runs, nothing is written), and the rule in
 * force is untouched.
 *
 *   node --import tsx src/cli/identity-domain-rejudge.ts [<companyId>]
 *
 * Uses DATA_DIR as the server does. Prints opaque ids and counts only — no
 * title, name, address or domain of anyone:
 *
 *   company <companyId>: <n> identities would change
 *     identity <identityId>: before <n> records → stays <n>, candidates <n> (<n>, <n> records)
 *       stays      <recordId> …
 *       candidate  <recordId> …
 *
 * The comparison itself is `shared/core/identity.ts` `rejudgeDomainOnlyMerges`.
 */
import Database from 'better-sqlite3'
import { rejudgeDomainOnlyMerges, type RejudgeMember } from '../../shared/core/identity'
import type { IdentityRepository } from '../ports/identities'

/** The report's lines for one company's identity storage (pure over the repository's reads). */
export function rejudgeLines(companyId: string, identities: Pick<IdentityRepository, 'memberRecordIds' | 'member'>): string[] {
  const members: RejudgeMember[] = []
  for (const recordId of identities.memberRecordIds()) {
    const m = identities.member(recordId)
    if (m) members.push({ recordId: m.recordId, identityId: m.identityId, kind: m.kind, email: m.email, domain: m.domain, held: m.held, how: m.how, joinedAt: m.joinedAt })
  }
  const changes = rejudgeDomainOnlyMerges(members)
  const lines = [`company ${companyId}: ${changes.length} identities would change`]
  for (const c of changes) {
    const sizes = c.candidates.map(g => g.recordIds.length).join(', ')
    lines.push(`  identity ${c.identityId}: before ${c.before.length} records → stays ${c.stays.length}, candidates ${c.candidates.length} (${sizes} records)`)
    lines.push(`    stays      ${c.stays.join(' ')}`)
    for (const g of c.candidates) lines.push(`    candidate  ${g.recordIds.join(' ')}`)
  }
  return lines
}

/** Every company (or the one named) of the database at `dbPath`, opened read-only. */
export async function rejudgeReport(dbPath: string, onlyCompany?: string): Promise<string[] | null> {
  const conn = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const { sqliteCompanyData } = await import('../adapters/sqlite/company-data')
    const source = sqliteCompanyData(conn)
    const companies = (conn.prepare('SELECT id FROM companies ORDER BY id').all() as Array<{ id: string }>).map(r => r.id)
    if (onlyCompany !== undefined && !companies.includes(onlyCompany)) return null
    return (onlyCompany !== undefined ? [onlyCompany] : companies).flatMap(id => rejudgeLines(id, source.forCompany(id).identities))
  } finally {
    conn.close()
  }
}

async function main(argv: string[]): Promise<number> {
  if (argv.length > 1) { console.error('Usage: identity-domain-rejudge.ts [<companyId>]'); return 2 }
  const { APP_DB_PATH } = await import('../lib/config')
  const lines = await rejudgeReport(APP_DB_PATH, argv[0])
  if (lines === null) { console.error('No such company.'); return 1 }
  for (const line of lines) console.log(line)
  return 0
}

if (process.argv[1]?.endsWith('identity-domain-rejudge.ts')) {
  main(process.argv.slice(2)).then(code => process.exit(code), () => { console.error('Could not read the database.'); process.exit(1) })
}
