/**
 * How often the person who decided an AI's request could not read what the server had handed that AI in the same
 * consultation before it asked: a read for the server's operator, to see whether anything is worth building. **Changes
 * nothing**: the database is opened read-only (no migration runs).
 *
 *   node --import tsx src/cli/handed-counts.ts [--days <1-90>] [<companyId>]      (30 days unless said)
 *
 * Uses DATA_DIR as the server does. Prints totals only, never a record, a title or a person:
 *
 *   company <companyId> last <n> days, kept since <YYYY-MM-DD | never>: records and mails only
 *     requests <n> decided by another person than the AI's member
 *       unreadable-opened <n>   something the AI opened is not the decider's to read
 *       unreadable-listed <n>   only a row of a list is not
 *       cannot-say <n>          none known, but some cannot be told (a Drive file, text from outside, a removed record, nothing kept)
 *       all-kept-readable <n>   all that was kept is
 *
 *       not kept, so in no number: <what `NOT_KEPT` names>
 *
 * How to read it: reading is asked **as of now**, not of the day it was decided; someone covering for an absent person is
 * asked as themselves. `all-kept-readable` says it of what was kept alone (`NOT_KEPT` was read or not, nobody can tell
 * here). A consultation begun before `kept since` is counted by what came after.
 */
import Database from 'better-sqlite3'
import { sqliteCompanyData } from '../adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../adapters/sqlite/memberships'
import { systemClock } from '../adapters/system'
import type { CompanyData } from '../ports/company-data'
import type { Handed } from '../ports/records'
import { memberNow, type Member } from '../services/access'
import { concernedReadingOf, createApprovalAccess } from '../services/approval-access'
import { createFixedPayloads } from '../services/fixed-payloads'
import { readRow } from '../services/readable-row'
import { recordReader, type ConcernedReading } from '../services/record-access'
import { MAIL_VISIBILITY_DEFAULT } from '../../shared/core/mail-visibility'

const DAY_MS = 86_400_000
const APPROVAL_TYPE = 'approval'
const DECIDED: ReadonlySet<string> = new Set(['approve', 'send_back'])
export const VERDICTS = ['unreadable-opened', 'unreadable-listed', 'cannot-say', 'all-kept-readable'] as const
/** What an AI may read that is not kept: said beside every count. */
export const NOT_KEPT = 'company files (search, content, tree), the member\'s own calendar, the member\'s 決めること and 催促 as their app shows them, reads through the broker, files and commands on the PC, the member\'s own tools'
export type Verdict = typeof VERDICTS[number]

/** One request's: a known "not theirs to read" wins over what cannot be told. */
export function verdictOf(handed: readonly Handed[], reads: (recordId: string) => boolean | null): Verdict {
  let listed = false
  let unsure = handed.length === 0
  for (const h of handed) {
    const read = h.kind === 'record' ? reads(h.ref) : null
    if (read === false && h.how === 'opened') return 'unreadable-opened'
    if (read === false) listed = true
    if (read === null) unsure = true
  }
  return listed ? 'unreadable-listed' : unsure ? 'cannot-say' : 'all-kept-readable'
}

function countCompany(handle: CompanyData, since: string, memberOf: (userId: string) => Member | null, concerned: ConcernedReading): Record<Verdict, number> {
  const counts: Record<Verdict, number> = { 'unreadable-opened': 0, 'unreadable-listed': 0, 'cannot-say': 0, 'all-kept-readable': 0 }
  let after: string | null = null
  for (;;) {
    const page = handle.records.candidatePage({ types: [APPROVAL_TYPE], changedSince: since }, after, 200)
    for (const { id } of page) {
      const entries = handle.records.ledger(id)
      const asked = entries.find(e => e.version === 1)
      const decided = entries.find(e => DECIDED.has(e.action) && e.actorKind === 'human' && e.at >= since)
      if (!asked || asked.actorKind !== 'ai' || !asked.conversationId || !decided || decided.actorId === asked.actorId) continue
      const member = memberOf(decided.actorId)
      const reader = member && recordReader(member, handle.scopes.listWithRules(), concerned)
      const handed = handle.records.handedTo(asked.actorId, asked.conversationId, asked.at).filter(h => h.ref !== id)
      counts[verdictOf(handed, ref => {
        const row = handle.records.byIds([ref])[0]
        return member && reader && row ? readRow(reader, member, handle.records, row).kind === 'readable' : null
      })] += 1
    }
    if (page.length < 200) return counts
    after = page[page.length - 1].id
  }
}

/** The report of the server's databases (`auth` has the accounts' addresses); null when the company named is not there. `db/index.ts` is never imported (it would migrate). */
export function handedCountReport(paths: { app: string; auth: string }, options: { company?: string; days: number; now: number }): string[] | null {
  const conn = new Database(paths.app, { readonly: true, fileMustExist: true })
  let auth: Database.Database | null = null
  try {
    auth = new Database(paths.auth, { readonly: true, fileMustExist: true })
    const address = auth.prepare('SELECT email FROM user WHERE id = ?')
    const companies = (conn.prepare('SELECT id FROM companies ORDER BY id').all() as Array<{ id: string }>).map(r => r.id)
    if (options.company !== undefined && !companies.includes(options.company)) return null
    const companyData = sqliteCompanyData(conn)
    const memberships = sqliteMembershipRepository(conn)
    const access = createApprovalAccess({
      companyData, fixed: createFixedPayloads({ companyData, clock: systemClock }),
      managedFolders: (companyId, userId) => {
        const handle = companyData.forCompany(companyId)
        const managed = new Set(handle.scopes.managedDepartmentIds(userId))
        return handle.departments.folders().filter(d => managed.has(d.id)).map(d => d.folder.normalize('NFC'))
      },
    })
    const emailOf = (userId: string) => (address.get(userId) as { email: string } | undefined)?.email ?? null
    const concerned = concernedReadingOf(companyData, access, {
      visibility: companyId => companyData.forCompany(companyId).mailVisibility.get()?.level ?? MAIL_VISIBILITY_DEFAULT, emailOf,
    })
    const since = new Date(options.now - options.days * DAY_MS).toISOString()
    return (options.company !== undefined ? [options.company] : companies).flatMap(id => conn.transaction(() => {
      const handle = companyData.forCompany(id)
      const counts = countCompany(handle, since, userId => memberNow(memberships.roleOf, id, userId), concerned)
      const total = VERDICTS.reduce((sum, v) => sum + counts[v], 0)
      return [
        `company ${id} last ${options.days} days, kept since ${handle.records.handedSince()?.slice(0, 10) ?? 'never'}: records and mails only`,
        `  requests ${total}`, ...VERDICTS.map(v => `    ${v} ${counts[v]}`),
        `    not kept, so in no number: ${NOT_KEPT}`,
      ]
    })())
  } finally {
    auth?.close()
    conn.close()
  }
}

async function main(argv: string[]): Promise<number> {
  const args = [...argv]
  let days = 30
  const at = args.indexOf('--days')
  if (at >= 0) {
    days = /^[1-9]\d?$/.test(args[at + 1] ?? '') ? Number(args[at + 1]) : 0
    args.splice(at, 2)
  }
  if (days < 1 || days > 90 || args.length > 1) { console.error('Usage: handed-counts.ts [--days <1-90>] [<companyId>]'); return 2 }
  const { APP_DB_PATH, AUTH_DB_PATH } = await import('../lib/config')
  const lines = handedCountReport({ app: APP_DB_PATH, auth: AUTH_DB_PATH }, { days, now: Date.now(), ...(args[0] !== undefined ? { company: args[0] } : {}) })
  if (lines === null) { console.error('No such company.'); return 1 }
  for (const line of lines) console.log(line)
  return 0
}

if (process.argv[1]?.endsWith('handed-counts.ts')) {
  main(process.argv.slice(2)).then(code => process.exit(code), () => { console.error('Could not read the database.'); process.exit(1) })
}
