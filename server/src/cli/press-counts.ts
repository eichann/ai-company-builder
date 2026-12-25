/**
 * How many times people pressed, per operation of a screen and per send of a browser Skill (段0 of 「慣れた仕事は、
 * 押さずに任せる」): a read for the server's operator, to see whether removing presses is worth building. **Changes
 * nothing**: the database is opened read-only (no migration runs). A process of its own: the server's requests never wait
 * for it.
 *
 *   node --import tsx src/cli/press-counts.ts [--days <1-366>] [<companyId>]      (30 days unless said)
 *
 * Uses DATA_DIR as the server does. Prints totals only; what a line may say is services/press-counts.ts (a count of one
 * person as a range):
 *
 *   company <companyId> last <n> days
 *     screen plugin <plugin> | unmarked <type>.<action> changes <n> people <n> [on-ai-proposal <n>]
 *     browser start-card skill <name> | no-skill presses <n> people <n>
 *     browser press skill <name> version <hash> send <i> presses <n> people <n> person-days-with-one <n> with-several <n>
 *     browser press … day <YYYY-MM-DD> presses <n> people <n>
 *     browser application-press card | list skill <name> | not-sent presses <n> applications <n> people <n>
 *
 * How to read it: `changes` is records changed, so one press that changes three records counts three. `unmarked` is ACB's own
 * screens, and business screens from before the ledger marked them. A person's day with several presses only hints at work
 * one press could cover. A press whose time ran out before it was sent is counted for a send, not for an application (its
 * row forgets it).
 */
import Database from 'better-sqlite3'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import { companyDayOf } from '../../shared/core/company-day'
import { sqliteBrowserPressCounts } from '../adapters/sqlite/browser-press-counts'
import { sqliteScreenPressCounts } from '../adapters/sqlite/record-press-counts'
import { pressCountLines } from '../services/press-counts'

const DAY_MS = 86_400_000

/**
 * The report for every company (or the one named) of the database at `dbPath`; `db/index.ts` is never imported (it would
 * open the server's database for writing and run migrations). Null when the company named is not there.
 */
export function pressCountReport(dbPath: string, options: { company?: string; days: number; now: number }): string[] | null {
  const conn = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const companies = (conn.prepare('SELECT id FROM companies ORDER BY id').all() as Array<{ id: string }>).map(r => r.id)
    if (options.company !== undefined && !companies.includes(options.company)) return null
    const read = { screens: sqliteScreenPressCounts(conn), browser: sqliteBrowserPressCounts(conn, at => companyDayOf(at, DEFAULT_COMPANY_TIME_ZONE)) }
    const since = new Date(options.now - options.days * DAY_MS).toISOString()
    return (options.company !== undefined ? [options.company] : companies)
      .flatMap(id => [`company ${id} last ${options.days} days`, ...pressCountLines(id, since, read).map(l => `  ${l}`)])
  } finally {
    conn.close()
  }
}

async function main(argv: string[]): Promise<number> {
  const args = [...argv]
  let days = 30
  const at = args.indexOf('--days')
  if (at >= 0) {
    days = /^[1-9]\d{0,2}$/.test(args[at + 1] ?? '') ? Number(args[at + 1]) : 0
    args.splice(at, 2)
  }
  if (days < 1 || days > 366 || args.length > 1) { console.error('Usage: press-counts.ts [--days <1-366>] [<companyId>]'); return 2 }
  const { APP_DB_PATH } = await import('../lib/config')
  const lines = pressCountReport(APP_DB_PATH, { days, now: Date.now(), ...(args[0] !== undefined ? { company: args[0] } : {}) })
  if (lines === null) { console.error('No such company.'); return 1 }
  for (const line of lines) console.log(line)
  return 0
}

if (process.argv[1]?.endsWith('press-counts.ts')) {
  main(process.argv.slice(2)).then(code => process.exit(code), () => { console.error('Could not read the database.'); process.exit(1) })
}
