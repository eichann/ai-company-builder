/**
 * What the companies added to the core types (`.acb/types/task.md`…) and what of it this version does not use
 * (shared/core/core-type-extension.ts) — for the server's operator, run with the new version's code **before** the
 * server is updated: records in a state the company had added are stuck once it is not used.
 *
 *   node --import tsx src/cli/type-extensions.ts [<companyId>]
 *   node --import tsx src/cli/type-extensions.ts --move <companyId> <type> <from> <to>
 *
 * - Without `--move`: **changes nothing** (the database is opened read-only). Prints internal names and counts only —
 *   never a title, a person or a label:
 *     company <companyId>
 *       <type> adds field|link|action <name> [records <n>]      (records: how many hold a value)
 *       <type> unused state <name> records <n>                   (records: how many are in the state)
 *       <type> unused field|link|action|option <name>            (option: the field whose added options are not used)
 *         move them: --move <companyId> <type> <name> <one of the core's states>
 * - `--move`: the records of a core type in `<from>` — a state the core does not have — go to `<to>`, one of the core's
 *   unfinished ones (for 承認のお願い and 送るもの only where they start: nothing is approved or sent by a move). One ledger
 *   entry each, by the server's migration actor; no value changes and nobody is told. Beside a running server or not,
 *   before the update or after it. Run twice, the second finds nothing. Runs no startup migration.
 *
 * Uses DATA_DIR as the server does.
 */
import Database from 'better-sqlite3'
import { SERVICE_STATE_TYPES } from '../../shared/core/core-types'
import { companyTypePart, unusedCompanyParts } from '../../shared/core/core-type-extension'
import type { TypeDefinition } from '../../shared/core/record-types'
import { sqliteCompanyData } from '../adapters/sqlite/company-data'
import { moveCompanyRecordsToCoreState } from '../adapters/sqlite/records'
import type { RecordRepository } from '../ports/records'
import { currentTypes } from '../services/record-index'

/** The core's states a stuck record may be moved to: unfinished, no proposal; a machine the core runs only where it starts. */
const movableTo = (core: TypeDefinition): string[] =>
  core.states.filter(s => (SERVICE_STATE_TYPES.includes(core.name) ? s === core.initial : !core.final.includes(s) && !(core.proposalStates ?? []).includes(s)))

/** Calls `each` with every live record's state row of `type` (in `states`, when given), a page at a time. */
function eachState(records: RecordRepository, type: string, states: string[] | null, each: (fields: () => Record<string, unknown>) => void): void {
  for (let after: string | null = null; ;) {
    const page = records.candidatePage({ types: [type], ...(states ? { states } : {}) }, after, 500)
    if (page.length === 0) return
    for (const s of records.states(page.map(r => r.id))) each(() => JSON.parse(s.fields) as Record<string, unknown>)
    after = page[page.length - 1].id
  }
}

function companyLines(companyId: string, records: RecordRepository): string[] {
  const lines = [`company ${companyId}`]
  const stored = records.typeVersions()
  for (const [type, t] of [...currentTypes(records)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const { core } = t
    if (!core) continue
    const { added } = companyTypePart(core, t.definition)
    const holding = new Map(Object.keys(added.fields).map(f => [f, 0]))
    if (holding.size > 0) {
      eachState(records, type, null, fields => {
        const values = fields()
        for (const [f, n] of holding) if ((values[f] ?? null) !== null) holding.set(f, n + 1)
      })
    }
    for (const [f, n] of holding) lines.push(`  ${type} adds field ${f} records ${n}`)
    for (const l of Object.keys(added.links)) lines.push(`  ${type} adds link ${l}`)
    for (const a of Object.keys(added.actions)) lines.push(`  ${type} adds action ${a}`)
    for (const u of unusedCompanyParts(core, stored.filter(r => r.name === type))) {
      if (u.part !== 'state') { lines.push(`  ${type} unused ${u.part} ${u.name}`); continue }
      let n = 0
      eachState(records, type, [u.name], () => { n++ })
      lines.push(`  ${type} unused state ${u.name} records ${n}`)
      if (n > 0) lines.push(`    move them: --move ${companyId} ${type} ${u.name} <${movableTo(core).join('|')}>`)
    }
  }
  return lines
}

/** Exit code: 0 done, 1 refused, 2 usage. */
export function runTypeExtensionsCommand(argv: string[], deps: { dbPath: string; out: (line: string) => void; now?: () => string }): number {
  const move = argv[0] === '--move'
  if (move ? argv.length !== 5 : argv.length > 1 || argv[0]?.startsWith('--')) {
    deps.out('Usage: type-extensions.ts [<companyId>] | --move <companyId> <type> <from> <to>')
    return 2
  }
  const conn = new Database(deps.dbPath, { readonly: !move, fileMustExist: true })
  try {
    const companies = (conn.prepare('SELECT id FROM companies ORDER BY id').all() as Array<{ id: string }>).map(r => r.id)
    const only = move ? argv[1] : argv[0]
    if (only !== undefined && !companies.includes(only)) { deps.out('No such company.'); return 1 }
    if (!move) {
      const source = sqliteCompanyData(conn)
      for (const id of only !== undefined ? [only] : companies) for (const l of companyLines(id, source.forCompany(id).records)) deps.out(l)
      return 0
    }
    const [, companyId, type, from, to] = argv
    // The core in force, as the server reads it: a newer build's when the server was put back.
    const core = currentTypes(sqliteCompanyData(conn).forCompany(companyId).records).get(type)?.core
    if (!core) { deps.out('Not a core type.'); return 1 }
    if (core.states.includes(from)) { deps.out('That state is one of the core\'s: its records move by their own actions.'); return 1 }
    if (!movableTo(core).includes(to)) { deps.out(`The records may be moved to: ${movableTo(core).join(', ')}`); return 1 }
    conn.pragma('busy_timeout = 10000')
    conn.pragma('foreign_keys = ON')
    const moved = moveCompanyRecordsToCoreState(conn, companyId, { type, from, to, typeVersion: core.version, at: (deps.now ?? (() => new Date().toISOString()))() })
    deps.out(`company ${companyId}: ${moved} ${type} records ${from} → ${to}`)
    return 0
  } finally {
    conn.close()
  }
}

if (process.argv[1]?.endsWith('type-extensions.ts')) {
  import('../lib/config')
    .then(({ APP_DB_PATH }) => process.exit(runTypeExtensionsCommand(process.argv.slice(2), { dbPath: APP_DB_PATH, out: line => console.log(line) })))
    .catch(() => { console.error('Could not read the database.'); process.exit(1) })
}
