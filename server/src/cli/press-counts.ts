/**
 * How many times people pressed, per operation of a screen and per send of a browser Skill (段0 of 「慣れた仕事は、
 * 押さずに任せる」): a read for the server's operator, to see whether removing presses is worth building. **Changes
 * nothing**: the database is opened read-only (no migration runs). A process of its own: the server's requests never wait
 * for it.
 *
 *   node --import tsx src/cli/press-counts.ts [--days <1-366>] [<companyId>]      (30 days unless said)
 *
 * Uses DATA_DIR as the server does. Prints totals only:
 *
 *   company <companyId> last <n> days
 *     screen plugin <plugin> | unmarked <type>.<action> changes <n> people <n> [on-ai-proposal <range>]
 *     browser start-card skill <name> | no-skill presses <n> people <n>
 *     browser press skill <name> version <hash> send <i> presses <n> [and on days of one person <range>] people <n> person-days-with-one <n> with-several <n>
 *     browser press … day <YYYY-MM-DD> presses <n> people <n>
 *     browser application-press card | list skill <name> | not-sent presses <n> applications <n> people <n>
 *
 * What a line may say (`pressCountLines`, the one place that prints):
 * - **A count of one person is that person's own**: it is printed as a range with `(one person)`, never as a number, and a
 *   day only one person pressed on is left out. Nor may it be worked out from what is printed beside it: a send with such a
 *   day gives the days left out and its days × people as ranges, and a part of a count (`on-ai-proposal`) is always one.
 * - **Names**: a business plugin, a type and an action by their internal names, a company Skill by its name. A department's
 *   Skill by the number of its first approval (`department-skill#12`): its path would say the folder. Anything not in the
 *   shape of such a name is `(unnamed)`.
 *
 * Two runs with different `--days` can be subtracted from each other, so pass on one report, not a series.
 *
 * How to read it: `changes` is records changed, so one press that changes three records counts three. `unmarked` is ACB's own
 * screens, and business screens from before the ledger marked them. A person's day with several presses only hints at work
 * one press could cover. A press whose time ran out before it was sent is counted for a send, not for an application (its
 * row forgets it).
 */
import Database from 'better-sqlite3'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import { parseBrowserSkillPath } from '../../shared/core/browser-skill'
import { companyDayOf } from '../../shared/core/company-day'
import { sqliteBrowserPressCounts } from '../adapters/sqlite/browser-press-counts'
import { sqliteScreenPressCounts } from '../adapters/sqlite/record-press-counts'
import type { BrowserPressCounts, PressCount, PressedSend, PressedSkill, ScreenPressCounts } from '../ports/press-counts'

const DAY_MS = 86_400_000

/** A count of fewer people than this is one person's own. */
const MIN_PEOPLE = 2
const NAME_RE = /^[a-z][a-z0-9_.-]{0,80}$/

const nameOf = (v: string): string => (NAME_RE.test(v) ? v : '(unnamed)')
const range = (n: number): string => (n === 0 ? '0' : n < 10 ? '1-9' : n < 50 ? '10-49' : n < 200 ? '50-199' : '200+')
const ofOnePerson = (c: Pick<PressCount, 'people'>): boolean => c.people < MIN_PEOPLE

/** `n` as it may be printed beside the people it is of. */
const shown = (n: number, c: Pick<PressCount, 'people'>): string => (ofOnePerson(c) ? range(n) : String(n))
const people = (c: Pick<PressCount, 'people'>): string => (ofOnePerson(c) ? '(one person)' : `people ${c.people}`)

function skillWords(s: PressedSkill | null, none: string): string {
  if (s === null) return none
  const place = parseBrowserSkillPath(s.path)
  if (place && place.department === null) return `skill ${nameOf(place.name)}`
  return `department-skill#${s.firstApproval ?? '?'}`
}
const sendWords = (s: PressedSend): string => `${skillWords(s.skill, '')} version ${s.declaration.replace(/^sha256:/, '').slice(0, 8)} send ${s.send}`

export function pressCountLines(companyId: string, since: string, read: { screens: ScreenPressCounts; browser: BrowserPressCounts }): string[] {
  const lines: string[] = []
  for (const r of read.screens.screens(companyId, since)) {
    const from = r.plugin === null ? 'unmarked' : `plugin ${nameOf(r.plugin)}`
    const proposal = r.onProposal === 0 ? '' : ` on-ai-proposal ${range(r.onProposal)}`
    lines.push(`screen ${from} ${nameOf(r.type)}.${nameOf(r.action)} changes ${shown(r.count, r)} ${people(r)}${proposal}`)
  }
  for (const r of read.browser.startCards(companyId, since)) {
    lines.push(`browser start-card ${skillWords(r.skill, 'no-skill')} presses ${shown(r.count, r)} ${people(r)}`)
  }
  const days = read.browser.sendDays(companyId, since)
  for (const r of read.browser.sends(companyId, since)) {
    const name = sendWords(r)
    const open = days.filter(d => d.skill.path === r.skill.path && d.declaration === r.declaration && d.send === r.send && !ofOnePerson(d))
    const inOpen = open.reduce((sum, d) => sum + d.count, 0)
    const rest = r.count - inOpen
    const presses = rest === 0 ? String(r.count) : inOpen === 0 ? range(rest) : `${inOpen} and on days of one person ${range(rest)}`
    const personDays = (n: number) => (rest === 0 ? String(n) : range(n))
    lines.push(`browser press ${name} presses ${presses} ${people(r)} person-days-with-one ${personDays(r.singleDays)} with-several ${personDays(r.severalDays)}`)
    for (const d of open) lines.push(`browser press ${name} day ${d.day} presses ${d.count} people ${d.people}`)
  }
  for (const r of read.browser.applications(companyId, since)) {
    lines.push(`browser application-press ${r.list ? 'list' : 'card'} ${skillWords(r.skill, 'not-sent')} presses ${shown(r.count, r)} applications ${shown(r.applications, r)} ${people(r)}`)
  }
  return lines
}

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
      // One moment per company: a press made between two statements would make a total and its days disagree.
      .flatMap(id => [`company ${id} last ${options.days} days`, ...conn.transaction(() => pressCountLines(id, since, read))().map(l => `  ${l}`)])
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
