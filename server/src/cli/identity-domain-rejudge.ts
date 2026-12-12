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

type MemberRow = { record_id: string; identity_id: string; kind: string | null; email: string | null; domain: string | null; held: number; how: string; joined_at: string }

/** The report's lines for one company's identity members. */
export function rejudgeLines(companyId: string, members: readonly RejudgeMember[]): string[] {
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

/**
 * Every company (or the one named) of the database at `dbPath`. Only this read-only connection
 * is opened: no adapter or `db` module is imported (they would open the server's database for
 * writing, run migrations and switch it to WAL — Codex review 2026-12-12).
 */
export function rejudgeReport(dbPath: string, onlyCompany?: string): string[] | null {
  const conn = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const companies = (conn.prepare('SELECT id FROM companies ORDER BY id').all() as Array<{ id: string }>).map(r => r.id)
    if (onlyCompany !== undefined && !companies.includes(onlyCompany)) return null
    const read = conn.prepare('SELECT record_id, identity_id, kind, email, domain, held, how, joined_at FROM identity_members WHERE company_id = ? ORDER BY joined_at, record_id')
    return (onlyCompany !== undefined ? [onlyCompany] : companies).flatMap(id => rejudgeLines(id, (read.all(id) as MemberRow[]).map(r => ({
      recordId: r.record_id, identityId: r.identity_id, kind: r.kind as RejudgeMember['kind'], email: r.email, domain: r.domain,
      held: r.held === 1, how: r.how as RejudgeMember['how'], joinedAt: r.joined_at,
    }))))
  } finally {
    conn.close()
  }
}

async function main(argv: string[]): Promise<number> {
  if (argv.length > 1) { console.error('Usage: identity-domain-rejudge.ts [<companyId>]'); return 2 }
  const { APP_DB_PATH } = await import('../lib/config')
  const lines = rejudgeReport(APP_DB_PATH, argv[0])
  if (lines === null) { console.error('No such company.'); return 1 }
  for (const line of lines) console.log(line)
  return 0
}

if (process.argv[1]?.endsWith('identity-domain-rejudge.ts')) {
  main(process.argv.slice(2)).then(code => process.exit(code), () => { console.error('Could not read the database.'); process.exit(1) })
}
