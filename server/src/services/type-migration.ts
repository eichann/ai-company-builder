/**
 * The operator's type migration (型の移行 段C 順6; design 「ACB 最初の型の移行」 2026-12-12 §3–§5; records.md "Moving
 * records to new types"): 試す (trial) · 切り替える (apply) · 照合する (verify) · 戻す (rollback). Only the operator's
 * command (`cli/type-migration.ts`) builds it; no route, screen, AI or plugin reaches it. It never starts a server:
 * nothing here has a clock job, a notice, a push or an outside send.
 *
 * - **試す** reads only. It hands the old records to the conversion (stage C step 5: given as a `MigrationConversion`)
 *   and checks its plan — every old id has a destination for every role, nothing new is wider than the old records it
 *   comes from, a group made by an earlier run is reused unchanged — and makes the **approval package**: the old ids,
 *   a digest of each old record (values, title, links, every layer of who sees it, its version and ledger length), the
 *   type versions, the people's answers, the conversion's name and a digest of its plan, and the fingerprint of all of
 *   it. The package holds no record text: apply reads the records again and runs the conversion again.
 * - **切り替える** reads the package again and writes only when its fingerprint is the live data's: one old record
 *   changed (a title or a link alone included), a type version, the answers or the plan → nothing is written. Then
 *   the migration writer: start (the old type 「見るだけ」 from here on), 人物 → 契約 → 在籍 in the plan's role order,
 *   the left-out ones, 照合, 済み. Stopped anywhere, the same command resumes the switching run: a group's record is
 *   made once per company (`record_migration_made`), so nothing is made twice.
 * - **照合する**: every old id has a destination for every role, every destination's record is there, and no new record
 *   is read by anyone who does not read every old record it comes from.
 * - **戻す**: only while no new record was changed (no entry after the move's first, no other change of its row, no link
 *   from another record onto it) and the new types hold no record the move did not make (closing them would freeze
 *   it) — then, in one transaction, the run becomes 戻した: the old type opens, the new types
 *   become 「見るだけ」. Nothing is deleted. Changed → nothing is done, and the changed records are named.
 *   **Moving again after a rollback** reuses the records the rolled-back run made (same group keys): a plan must reuse
 *   every one of them with the same contents, or apply stops before writing (a record of the earlier run left out would
 *   open with the new types; one with other contents would not be what the owner approved).
 *
 * Reports name records by opaque ids, roles and type names, and groups by a keyed handle (never a group key, which
 * may be a name). A viewer's report holds only the old records that member reads; no total, no count of what they
 * cannot read, no group size unless they read the whole group.
 */
import { canonicalJson } from '../../shared/core/fixed-content'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import type { MigrationRunRow } from '../ports/record-migrations'
import type { Transactions } from '../ports/transactions'
import { createMigrationRecordWriter, migrationMadeShapeDiffers, placeWithinOld, type MigrationRefusal } from './record-engine/migration-writer'
import { createTypeRetirement, recordedMigrationRuns } from './type-retirement'
import { createMigrationReading, PAGE, type PlanCheck } from './type-migration-check'
import { handleOf, packageOf, readPackage, secretOf, type MigrationConversion, type MigrationPackage, type MigrationPlan } from './type-migration-package'
import { migrationViewerReport } from './type-migration-report'

// The conversion's contract and the package (type-migration-package.ts), the plan check (type-migration-check.ts):
// one place to import them from for the command and the conversions.
export {
  MIGRATION_PACKAGE_FORMAT, packageFingerprint, readPackage,
  type MigrationConversion, type MigrationLeftOut, type MigrationLinkTarget, type MigrationNote, type MigrationPackage,
  type MigrationPlan, type MigrationPlannedRecord, type MigrationQuestion, type MigrationSourceRecord,
} from './type-migration-package'
export type { PlanCheck } from './type-migration-check'

export interface TypeMigrationDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  memberships: Pick<MembershipRepository, 'roleOf' | 'listByCompany'>
}

export type TrialResult =
  | { ok: true; package: MigrationPackage; check: PlanCheck; oldRecords: number; plan: MigrationPlan }
  | { ok: false; reason: 'unknown-company-or-type' | 'conversion-differs' | 'plan-problems'; check?: PlanCheck; plan?: MigrationPlan; detail?: string }

export type ApplyRefusal =
  | 'package-damaged' | 'conversion-differs' | 'approver-not-owner' | 'package-stale' | 'another-run-switching'
  | 'plan-problems' | 'not-verified' | MigrationRefusal

export type ApplyResult =
  | { ok: true; runId: string; resumed: boolean; alreadyDone: boolean; made: Record<string, { created: number; reused: number }>; left: number; signal: 'not-sent' }
  | { ok: false; reason: ApplyRefusal; runId?: string; detail?: string[] }

export interface VerifyResult { ok: boolean; problems: string[]; oldRecords: number; destinations: number; newRecords: number }

export type RollbackResult =
  | { ok: true; runId: string; newRecords: number }
  | { ok: false; reason: 'run-not-found' | 'run-not-open' | 'not-latest-run' | 'changed'; changed?: Array<{ id: string; what: string[] }> }

/** Thrown inside apply's first transaction to roll the run's start back and answer this instead. */
class ApplyStop extends Error {
  constructor(readonly result: Extract<ApplyResult, { ok: false }>) { super('apply stopped') }
}

export function createTypeMigration(deps: TypeMigrationDeps) {
  const retirement = createTypeRetirement({ runsOf: recordedMigrationRuns(deps.companyData) })
  const roleOf = (companyId: string, userId: string) => deps.memberships.roleOf(companyId, userId)
  const writer = createMigrationRecordWriter({
    companyData: deps.companyData, transactions: deps.transactions, clock: deps.clock, ids: deps.ids,
    roleOf, isMember: (companyId, userId) => roleOf(companyId, userId) !== null,
    retirement: (companyId, type) => retirement.reasonOf(companyId, type),
  })
  const recordsOf = (companyId: string) => deps.companyData.forCompany(companyId).records
  const bookOf = (companyId: string) => deps.companyData.forCompany(companyId).recordMigrations
  const { readLive, checkPlan } = createMigrationReading({ companyData: deps.companyData, roleOf })

  function latestRun(companyId: string, oldType: string): MigrationRunRow | null {
    const runs = bookOf(companyId).runs().filter(r => r.oldType === oldType)
    return runs.length > 0 ? runs[runs.length - 1] : null
  }

  function verifyRun(companyId: string, run: MigrationRunRow, roles: readonly string[]): VerifyResult {
    const records = recordsOf(companyId)
    const book = bookOf(companyId)
    const problems: string[] = []
    const olds = new Map(records.byIds(run.oldIds).map(r => [r.id, r]))
    const made = new Set<string>()
    let destinations = 0
    for (const oldId of run.oldIds) {
      const old = olds.get(oldId)
      if (!old || old.removedAt !== null) { problems.push(`${oldId}: the old record is gone`); continue }
      for (const role of roles) {
        const d = book.destination(run.oldType, oldId, role)
        if (!d) { problems.push(`${oldId} ${role}: no destination`); continue }
        destinations++
        if (d.result !== 'migrated') continue
        const m = book.made(run.oldType, role, d.groupKey as string)
        const row = m ? records.byIds([m.recordId])[0] : undefined
        if (!m || !row || row.removedAt !== null || !run.newTypes.includes(row.type)) { problems.push(`${oldId} ${role}: its new record is not there`); continue }
        made.add(row.id)
        if (!placeWithinOld({ companyData: deps.companyData, roleOf }, companyId, row, old)) problems.push(`${row.id}: read by someone who does not read ${oldId}`)
      }
    }
    return { ok: problems.length === 0, problems, oldRecords: run.oldIds.length, destinations, newRecords: made.size }
  }

  /** The new records a run's old records went to (made by it or reused from an earlier run). */
  function newRecordsOf(companyId: string, run: MigrationRunRow): string[] {
    const book = bookOf(companyId)
    const ids = new Set<string>()
    for (const d of book.destinations(run.oldType)) {
      if (d.result !== 'migrated' || !run.oldIds.includes(d.oldId)) continue
      const m = book.made(run.oldType, d.role, d.groupKey as string)
      if (m) ids.add(m.recordId)
    }
    return [...ids].sort()
  }

  return {
    /** 試す: read only. The plan's check, and the package when there is no problem. */
    trial(companyId: string, conversion: MigrationConversion, answers: unknown): TrialResult {
      const live = readLive(companyId, conversion.oldType, conversion.newTypes)
      if (!live) return { ok: false, reason: 'unknown-company-or-type' }
      const plan = conversion.convert({ records: live.sources, answers, types: live.definitions })
      const check = checkPlan(companyId, conversion.oldType, conversion.newTypes, live, plan, secretOf(companyId, conversion, answers))
      if (check.problems.length > 0) return { ok: false, reason: 'plan-problems', check, plan }
      return { ok: true, package: packageOf(companyId, conversion, live, answers, plan), check, oldRecords: live.rows.size, plan }
    },

    /** A viewer's report of a trial (`type-migration-report.ts`); null for a non-member or a company or type not there. */
    viewerReport(companyId: string, userId: string, conversion: MigrationConversion, answers: unknown, plan: MigrationPlan): string[] | null {
      const live = readLive(companyId, conversion.oldType, conversion.newTypes)
      if (roleOf(companyId, userId) === null || !live) return null
      return migrationViewerReport(deps, companyId, userId, live, plan, secretOf(companyId, conversion, answers))
    },

    /** 切り替える: only the approved package, resumable, then 照合 and 済み. */
    apply(companyId: string, conversion: MigrationConversion, input: unknown, approvedBy: string): ApplyResult {
      const pkg = readPackage(input)
      if (!pkg || pkg.companyId !== companyId) return { ok: false, reason: 'package-damaged' }
      if (pkg.conversion !== conversion.id || pkg.oldType !== conversion.oldType) return { ok: false, reason: 'conversion-differs' }
      if (roleOf(companyId, approvedBy) !== 'owner') return { ok: false, reason: 'approver-not-owner' }
      // Close first, then look (Codex review 2026-12-13): the run starts (the old type 「見るだけ」 from here on) and the
      // live data is read and checked against the package **in the same transaction**. A change committed before it is
      // seen (→ stale, the start rolled back: no run, the type open as before); none can come after it, since every
      // writer checks the type again inside its own write's transaction. Never a moment where the package was checked
      // and the old type is still open.
      const begun = (() => {
        try {
          return deps.transactions.run(() => {
            const latest = latestRun(companyId, pkg.oldType)
            if (latest?.state === 'done' && latest.packageFingerprint === pkg.fingerprint) {
              return { done: true as const, runId: latest.id }
            }
            const switching = bookOf(companyId).switchingRun(pkg.oldType)
            if (switching && switching.packageFingerprint !== pkg.fingerprint) throw new ApplyStop({ ok: false, reason: 'another-run-switching', runId: switching.id })
            let run = switching
            if (!run) {
              const started = writer.start(companyId, {
                oldType: pkg.oldType, newTypes: pkg.newTypes, packageFingerprint: pkg.fingerprint, oldIds: Object.keys(pkg.records).sort(),
                approvedBy, approvedAt: deps.clock.now(),
              })
              if (!started.ok) throw new ApplyStop({ ok: false, reason: started.reason })
              run = started.run
            }
            const live = readLive(companyId, pkg.oldType, pkg.newTypes)
            if (!live) throw new ApplyStop({ ok: false, reason: 'package-stale', detail: ['types'] })
            const plan = conversion.convert({ records: live.sources, answers: pkg.answers, types: live.definitions })
            const now = packageOf(companyId, conversion, live, pkg.answers, plan)
            if (now.fingerprint !== pkg.fingerprint) {
              const ids = new Set([...Object.keys(pkg.records), ...Object.keys(now.records)])
              const detail = [...ids].filter(id => pkg.records[id] !== now.records[id]).sort()
              if (canonicalJson(pkg.typeVersions) !== canonicalJson(now.typeVersions)) detail.push('types')
              if (pkg.plan !== now.plan) detail.push('plan')
              throw new ApplyStop({ ok: false, reason: 'package-stale', detail })
            }
            const check = checkPlan(companyId, pkg.oldType, pkg.newTypes, live, plan, secretOf(companyId, conversion, pkg.answers))
            if (check.problems.length > 0) throw new ApplyStop({ ok: false, reason: 'plan-problems', detail: check.problems })
            return { done: false as const, run, plan, resumed: switching !== null }
          })
        } catch (error) {
          if (error instanceof ApplyStop) return error.result
          throw error
        }
      })()
      if ('ok' in begun) return begun
      if (begun.done) return { ok: true, runId: begun.runId, resumed: false, alreadyDone: true, made: {}, left: 0, signal: 'not-sent' }
      const { run, plan } = begun
      const switching = begun.resumed
      const book = bookOf(companyId)
      const made: Record<string, { created: number; reused: number }> = Object.fromEntries(plan.roles.map(r => [r, { created: 0, reused: 0 }]))
      // 人物 → 契約 → 在籍: a link points only to a role made before.
      for (const role of plan.roles) {
        for (const p of plan.records.filter(x => x.role === role)) {
          const links: Record<string, string[]> = {}
          for (const [name, targets] of Object.entries(p.links)) {
            links[name] = targets.map(t => book.made(pkg.oldType, t.role, t.groupKey)?.recordId ?? '')
          }
          const r = writer.make(companyId, run.id, {
            oldIds: p.oldIds, ...(p.placeFrom ? { placeFrom: p.placeFrom } : {}), role: p.role, groupKey: p.groupKey, type: p.type,
            title: p.title, state: p.state, fields: p.fields, links,
          })
          if (!r.ok) return { ok: false, reason: r.reason, runId: run.id, detail: [handleOf(secretOf(companyId, conversion, pkg.answers), p.role, p.groupKey)] }
          made[role][r.created ? 'created' : 'reused']++
        }
      }
      for (const l of plan.left) {
        const r = writer.leave(companyId, run.id, { oldId: l.oldId, role: l.role, result: l.result, reason: l.reason })
        if (!r.ok) return { ok: false, reason: r.reason, runId: run.id, detail: [`${l.oldId} ${l.role}`] }
      }
      const verified = verifyRun(companyId, run, plan.roles)
      if (!verified.ok) return { ok: false, reason: 'not-verified', runId: run.id, detail: verified.problems }
      const ended = writer.end(companyId, run.id, 'done')
      if (!ended.ok) return { ok: false, reason: ended.reason, runId: run.id }
      return { ok: true, runId: run.id, resumed: switching, alreadyDone: false, made, left: plan.left.length, signal: 'not-sent' }
    },

    /** 照合する: the run of this package (the latest with its fingerprint). */
    verify(companyId: string, input: unknown): VerifyResult | null {
      const pkg = readPackage(input)
      if (!pkg || pkg.companyId !== companyId) return null
      const run = bookOf(companyId).runs().filter(r => r.oldType === pkg.oldType && r.packageFingerprint === pkg.fingerprint).pop()
      return run ? verifyRun(companyId, run, pkg.roles) : null
    },

    /** 戻す: only the latest run of its old type, only while no new record was changed. Nothing is deleted. */
    rollback(companyId: string, runId: string): RollbackResult {
      const book = bookOf(companyId)
      const records = recordsOf(companyId)
      return deps.transactions.run((): RollbackResult => {
        const run = book.run(runId)
        if (!run) return { ok: false, reason: 'run-not-found' }
        if (run.state === 'rolled_back') return { ok: false, reason: 'run-not-open' }
        if (latestRun(companyId, run.oldType)?.id !== run.id) return { ok: false, reason: 'not-latest-run' }
        const ids = newRecordsOf(companyId, run)
        const ours = new Set(book.madeFor(run.oldType).map(m => m.recordId))
        const rows = new Map(records.byIds(ids).map(r => [r.id, r]))
        const states = new Map(records.states(ids).map(s => [s.recordId, s]))
        const linkedFrom = new Set(records.linksTo(ids).filter(l => !ours.has(l.sourceId)).map(l => l.targetId))
        const changed: Array<{ id: string; what: string[] }> = []
        for (const id of ids) {
          const row = rows.get(id)
          const what: string[] = []
          if (!row || row.removedAt !== null || row.updatedAt !== row.createdAt) what.push('row')
          if (states.get(id)?.version !== 1) what.push('state')
          const ledger = records.ledger(id)
          if (ledger.length !== 1) what.push('ledger')
          // Links and audience against what the move wrote: a path that writes no entry (an import's link update) too.
          else if (migrationMadeShapeDiffers(ledger[0], records.linksFrom([id]), row?.audience?.id ?? null)) what.push('links-or-audience')
          if (linkedFrom.has(id)) what.push('linked')
          if (what.length > 0) changed.push({ id, what })
        }
        // Rolling back closes the new types whole: a record of them the move did not make (a person's, the AI's, an
        // import's, made once 済み opened them) would be frozen with them. Then nothing is rolled back; they are named.
        for (let after: string | null = null; ;) {
          const page = records.candidatePage({ types: run.newTypes }, after, PAGE)
          for (const r of page) if (!ours.has(r.id)) changed.push({ id: r.id, what: ['not-made-by-the-move'] })
          if (page.length < PAGE) break
          after = page[page.length - 1].id
        }
        if (changed.length > 0) return { ok: false, reason: 'changed', changed }
        const ended = writer.end(companyId, run.id, 'rolled_back')
        if (!ended.ok) return { ok: false, reason: 'run-not-open' }
        return { ok: true, runId: run.id, newRecords: ids.length }
      })
    },

    /** The runs of a company (the operator's list: ids, types, states, times). */
    runs(companyId: string): MigrationRunRow[] {
      return bookOf(companyId).runs()
    },
  }
}

export type TypeMigration = ReturnType<typeof createTypeMigration>
