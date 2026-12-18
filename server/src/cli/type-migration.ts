/**
 * The operator's type migration commands (型の移行 段C 順6; records.md "Moving records to new types"). Run on the
 * server's machine, beside a running server or not; **never starts a server** — no clock, notice, push, inbox read or
 * outside send — and never runs the database's startup migrations: the tables must be there already (a server of this
 * version started once).
 *
 *   node --import tsx src/cli/type-migration.ts trial    <companyId> <oldType> [--answers <file>] [--package <out>] [--viewer <userId>]
 *   node --import tsx src/cli/type-migration.ts apply    <companyId> <package> --approved-by <ownerUserId>
 *   node --import tsx src/cli/type-migration.ts verify   <companyId> <package>
 *   node --import tsx src/cli/type-migration.ts rollback <companyId> <runId>
 *   node --import tsx src/cli/type-migration.ts runs     <companyId>
 *
 * - trial (試す): opens the database **read-only**; prints counts and problems; with `--package` writes the approval
 *   package (no record text: digests, ids, versions, the answers); with `--viewer` prints that member's report (only the
 *   old records they read) instead of the counts.
 * - apply (切り替える): only when the package's fingerprint is the live data's; resumes a switching run of the same
 *   package. Sends no `records` signal: the server's push lives in the server's process. Apps show the new records and
 *   the closed old type when they next read (a change they try before that is refused by the server).
 * - verify (照合する), rollback (戻す), runs: as `services/type-migration.ts` says.
 *
 * Prints opaque ids, type and role names, counts, group handles and the conversion's questions (ids naming old ids,
 * kinds, choices) only — never a title, a name, an address or a group key — except `--viewer`, whose report is that
 * member's own records. The answers file (`--answers`) answers the questions by id.
 *
 * The conversions (stage C step 5) are listed in `TYPE_MIGRATION_CONVERSIONS` by old type.
 */
import Database from 'better-sqlite3'
import { readFileSync, writeFileSync } from 'fs'
import { sqliteCompanyData } from '../adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../adapters/sqlite/memberships'
import { sqliteTransactions } from '../adapters/sqlite/transactions'
import { randomIds, systemClock } from '../adapters/system'
import type { Clock, IdGenerator } from '../ports/clock'
import { EDU_STUDENT_CONVERSION } from './type-migrations/edu-student'
import { createTypeMigration, type MigrationConversion, type MigrationPlan, type PlanCheck } from '../services/type-migration'

/** The conversion of each old type (stage C step 5's 受講生, wrapped for these commands). */
export const TYPE_MIGRATION_CONVERSIONS: Readonly<Record<string, MigrationConversion>> = { [EDU_STUDENT_CONVERSION.oldType]: EDU_STUDENT_CONVERSION }

export interface TypeMigrationCommandDeps {
  dbPath: string
  conversions: Readonly<Record<string, MigrationConversion>>
  out: (line: string) => void
  clock?: Clock
  ids?: IdGenerator
}

const USAGE = 'Usage: type-migration.ts trial <companyId> <oldType> [--answers <file>] [--package <out>] [--viewer <userId>]\n'
  + '       type-migration.ts apply <companyId> <package> --approved-by <userId> | verify <companyId> <package> | rollback <companyId> <runId> | runs <companyId>'

function parse(argv: string[]): { args: string[]; flags: Map<string, string> } | null {
  const args: string[] = []
  const flags = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--') || flags.has(a)) return null
      flags.set(a, v)
      i++
    } else args.push(a)
  }
  return { args, flags }
}

function countLines(check: PlanCheck): string[] {
  return [
    ...Object.entries(check.counts).map(([role, c]) => `  ${role}: make ${c.make}, reuse ${c.reuse}`),
    `  needs_review ${check.needsReview}, excluded ${check.excluded}, unconfirmed ${check.unconfirmed}, confirmed ${check.confirmed}, not_carried ${check.notCarried}`,
    `  problems ${check.problems.length}`,
    ...check.problems.map(p => `    ${p}`),
  ]
}

/** 分からない所, for the answers file: ids, kinds, the choices (none = answered in words), answered or not. */
function questionLines(plan: MigrationPlan | undefined): string[] {
  return (plan?.questions ?? []).map(q =>
    `  question ${q.id} ${q.answered ? 'answered' : q.blocking ? 'open (rows wait)' : 'open'} ${q.choices.length > 0 ? `choices ${q.choices.join('|')}` : 'text'}`)
}

/** Exit code: 0 done, 1 refused / stopped, 2 usage. */
export function runTypeMigrationCommand(argv: string[], deps: TypeMigrationCommandDeps): number {
  const parsed = parse(argv)
  const [command, companyId, target] = parsed?.args ?? []
  const want = { trial: 3, apply: 3, verify: 3, rollback: 3, runs: 2 } as Record<string, number>
  const allowed: Record<string, string[]> = { trial: ['--answers', '--package', '--viewer'], apply: ['--approved-by'] }
  if (!parsed || !(command in want) || parsed.args.length !== want[command]
    || [...parsed.flags.keys()].some(f => !(allowed[command] ?? []).includes(f))
    || (command === 'apply' && !parsed.flags.has('--approved-by'))) {
    deps.out(USAGE)
    return 2
  }
  const { flags } = parsed
  const readOnly = command === 'trial' || command === 'verify' || command === 'runs'
  const conn = new Database(deps.dbPath, { readonly: readOnly, fileMustExist: true })
  try {
    // A database this version's server has not migrated yet: nothing to run against (and nothing is migrated here).
    if (!conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'record_migration_runs'").get()) {
      deps.out('The database has no migration tables yet: start this version of the server once first.')
      return 1
    }
    if (!conn.prepare('SELECT 1 FROM companies WHERE id = ?').get(companyId)) { deps.out('No such company.'); return 1 }
    if (!readOnly) {
      conn.pragma('busy_timeout = 10000')
      conn.pragma('foreign_keys = ON')
    }
    const migration = createTypeMigration({
      companyData: sqliteCompanyData(conn), transactions: sqliteTransactions(conn), clock: deps.clock ?? systemClock,
      ids: deps.ids ?? randomIds, memberships: sqliteMembershipRepository(conn),
    })
    const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))
    const conversionFor = (oldType: string) => (Object.prototype.hasOwnProperty.call(deps.conversions, oldType) ? deps.conversions[oldType] : null)

    if (command === 'trial') {
      const conversion = conversionFor(target)
      if (!conversion) { deps.out(`No conversion for ${target}.`); return 1 }
      const answers = flags.has('--answers') ? readJson(flags.get('--answers') as string) : null
      const r = migration.trial(companyId, conversion, answers)
      if (flags.has('--viewer')) {
        if (!r.ok) { deps.out('The plan has problems: no report.'); return 1 }
        const lines = migration.viewerReport(companyId, flags.get('--viewer') as string, conversion, answers, r.plan)
        if (!lines) { deps.out('No such member.'); return 1 }
        for (const l of lines) deps.out(l)
        return 0
      }
      deps.out(`company ${companyId}: ${conversion.oldType} → ${conversion.newTypes.join(', ')} (${conversion.id})`)
      if (!r.ok) {
        if (r.check) for (const l of [...countLines(r.check), ...questionLines(r.plan)]) deps.out(l)
        else deps.out(`  ${r.reason}`)
        return 1
      }
      deps.out(`  old records ${r.oldRecords}`)
      for (const l of [...countLines(r.check), ...questionLines(r.plan)]) deps.out(l)
      if (flags.has('--package')) writeFileSync(flags.get('--package') as string, `${JSON.stringify(r.package, null, 2)}\n`, { mode: 0o600 })
      deps.out(`  fingerprint ${r.package.fingerprint}`)
      return 0
    }

    if (command === 'apply' || command === 'verify') {
      const pkg = readJson(target) as { oldType?: unknown }
      if (command === 'verify') {
        const v = migration.verify(companyId, pkg)
        if (!v) { deps.out('No run of this package.'); return 1 }
        deps.out(`verify: old records ${v.oldRecords}, destinations ${v.destinations}, new records ${v.newRecords}, problems ${v.problems.length}`)
        for (const p of v.problems) deps.out(`  ${p}`)
        return v.ok ? 0 : 1
      }
      const conversion = typeof pkg.oldType === 'string' ? conversionFor(pkg.oldType) : null
      if (!conversion) { deps.out('No conversion for this package.'); return 1 }
      const r = migration.apply(companyId, conversion, pkg, flags.get('--approved-by') as string)
      if (!r.ok) {
        deps.out(`apply stopped: ${r.reason}${r.runId ? ` (run ${r.runId} stays switching: apply again to resume, or roll it back)` : ' (nothing written)'}`)
        for (const d of r.detail ?? []) deps.out(`  ${d}`)
        return 1
      }
      if (r.alreadyDone) { deps.out(`apply: run ${r.runId} is already done.`); return 0 }
      deps.out(`apply: run ${r.runId} done${r.resumed ? ' (resumed)' : ''}`)
      for (const [role, c] of Object.entries(r.made)) deps.out(`  ${role}: created ${c.created}, reused ${c.reused}`)
      deps.out(`  left out ${r.left}`)
      deps.out('  records signal: not sent (apps read again on their own)')
      return 0
    }

    if (command === 'rollback') {
      const r = migration.rollback(companyId, target)
      if (!r.ok) {
        deps.out(`rollback refused: ${r.reason}`)
        for (const c of r.changed ?? []) deps.out(`  changed ${c.id}: ${c.what.join(', ')}`)
        return 1
      }
      deps.out(`rollback: run ${r.runId} rolled back; ${r.newRecords} new records kept, view only`)
      return 0
    }

    for (const run of migration.runs(companyId)) {
      deps.out(`run ${run.id}: ${run.oldType} → ${run.newTypes.join(', ')} ${run.state} started ${run.startedAt} updated ${run.updatedAt}`)
    }
    return 0
  } finally {
    conn.close()
  }
}

async function main(argv: string[]): Promise<number> {
  const { APP_DB_PATH } = await import('../lib/config')
  return runTypeMigrationCommand(argv, { dbPath: APP_DB_PATH, conversions: TYPE_MIGRATION_CONVERSIONS, out: line => console.log(line) })
}

if (process.argv[1]?.endsWith('type-migration.ts')) {
  main(process.argv.slice(2)).then(code => process.exit(code), () => { console.error('The command failed.'); process.exit(1) })
}
