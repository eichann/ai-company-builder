/**
 * What every operation of the member-facing engine shares: the company's
 * records (when the feature is on) with the member's reader, where a record's
 * file is, who can read a place, the current state, the history line and the
 * push-channel notice.
 */
import { findPrivateScope } from '../../../shared/core/permissions'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../shared/core/calendar'
import { companyDayOf } from '../../../shared/core/company-day'
import { normalizeRepoPath } from '../../../shared/core/paths'
import type { TypeDefinition } from '../../../shared/core/record-types'
import type { LedgerValue } from '../../../shared/core/record-ledger'
import type { RecordSummary } from '../../../shared/types/records'
import type { RecordFileRepo } from '../../ports/record-files'
import type { RecordAccessRow, RecordRepository, RecordRow } from '../../ports/records'
import { logError, logId } from '../../lib/error-log'
import type { Member } from '../access'
import type { Outcome } from '../outcome'
import { BY_PLACE, recordReader, type RecordReader } from '../record-access'
import { recordSummaries } from '../records'
import { bad, FOLDER_NOT_PLACEABLE } from './refusals'
import type { ActorInput, AfterActionListener, RecordChange, RecordEngineDeps, RoleHolders } from './types'

/** A run kept near its record (`Member.recordsWithin`) points no field at another: nothing is brought near that way, and it is not told whether there is one. */
export const outOfReach = (member: Member, value: unknown): boolean => member.recordsWithin !== undefined && value !== null && !member.recordsWithin.has(String(value))
export const OUT_OF_REACH = 'この仕事で読める記録の id で入れてください'

export function engineContext(deps: RecordEngineDeps) {
  const { companyData, transactions, clock } = deps
  /** Business roles' holders (plan C3), bound once by the plugins lane (`useRoles`); none until then. */
  let roleHolders: RoleHolders | null = null
  const roles = () => roleHolders
  const useRoles = (r: RoleHolders) => { roleHolders = r }
  /** Bound once by the plugins lane (`useAfterAction`, plan C5); nothing until then. */
  let afterActionListener: AfterActionListener | null = null
  const useAfterAction = (f: AfterActionListener) => { afterActionListener = f }
  const afterAction: AfterActionListener = async (member, actor, done) => {
    try { await afterActionListener?.(member, actor, done) } catch { /* the action stands; the reaction is best effort */ }
  }

  function open(member: Member): { records: RecordRepository; reader: RecordReader } | null {
    const handle = companyData.forCompany(member.companyId)
    if (!handle.records.settings().enabled) return null
    return { records: handle.records, reader: recordReader(member, handle.scopes.listWithRules(), deps.concerned) }
  }

  /** The repository and repository-relative path of a record's file. */
  function fileOf(member: Member, row: RecordRow): { repo: RecordFileRepo; path: string } | null {
    if (row.path === null) return null
    const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
    const priv = findPrivateScope(scopes, row.path)
    if (priv && priv.repoId) return { repo: { kind: 'scope', repoId: priv.repoId }, path: row.path.slice(priv.path.length + 1) }
    return { repo: { kind: 'company' }, path: row.path }
  }

  /**
   * May `userId` read a record at this place (their own read access: private
   * folder, scope rules)? An assignee who cannot would be handed work they
   * cannot see.
   */
  function canRead(companyId: string, userId: string, place: RecordAccessRow): boolean {
    const role = deps.roleOf(companyId, userId)
    if (role === null) return false
    return recordReader({ companyId, userId, role }, companyData.forCompany(companyId).scopes.listWithRules(), BY_PLACE).record(place)
  }

  /**
   * A folder a server-only record may be placed in (its readers' place): a
   * company path the member reads, outside every private folder unless `privateAllowed` says so. Every
   * refusal is one answer (`FOLDER_NOT_PLACEABLE`), also the one `checkPlace`
   * gives for a folder that is not there: a private folder's name is never
   * confirmed to someone who cannot read it (audit B-M1).
   */
  function placeFolder(member: Member, type: string, raw: unknown, reader: RecordReader, privateAllowed?: (folder: string) => boolean): string | Outcome<never> {
    const f = typeof raw === 'string' ? normalizeRepoPath(raw) : null
    if (!f) return bad('folder must be a company path')
    const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
    // A private folder only where the caller allows it (a task shown to its まとまり's folder, a まとまり
    // made in its own private folder: records.md "A task and its 案件・プロジェクト"), and then only
    // for a reader — the same one answer as every other refusal.
    const priv = findPrivateScope(scopes, f)
    if ((priv && !privateAllowed?.(f)) || !reader.record({ id: '', type, scopeId: null, path: null, folder: f, personalOwner: null, members: null, audience: null, typeAudience: null })) {
      return bad(FOLDER_NOT_PLACEABLE.error, FOLDER_NOT_PLACEABLE.code)
    }
    return f
  }

  function stateOf(records: RecordRepository, row: RecordRow, def: TypeDefinition) {
    const s = records.states([row.id])[0]
    let fields: Record<string, LedgerValue> = {}
    try { fields = s ? JSON.parse(s.fields) as Record<string, LedgerValue> : {} } catch { fields = {} }
    return { version: s?.version ?? 0, state: s ? s.state : def.initial, fields }
  }

  function historyLine(member: Member, row: RecordRow, label: string, actor: ActorInput, note: string, at: string) {
    const file = fileOf(member, row)
    if (!file) return
    // Facts by the machine, a few words by a person: no names in files (13.10) — the member's id.
    // The company's day, never the UTC day of `at` (before 9 a.m. in Japan that is yesterday, #766).
    // A zone the runtime does not know falls back to the default zone's day, never to UTC's.
    const day = companyDayOf(at, deps.timeZoneOf?.(member.companyId) ?? DEFAULT_COMPANY_TIME_ZONE) ?? companyDayOf(at, DEFAULT_COMPANY_TIME_ZONE) ?? at.slice(0, 10)
    const line = `${day} ${label}（${member.userId}${actor.kind === 'ai' ? '・AI 経由' : ''}）${note ? `：${note.slice(0, 200)}` : ''}`
    deps.files.appendHistoryLine(member.companyId, file.repo, file.path, line)
      .catch(err => logError('records', 'Writing the history line failed', err, { company: logId(member.companyId) }))
  }

  /** Every reader of the record learns it changed (the `records` signal; never throws into the engine). */
  function changed(companyId: string, recordId: string) {
    try { deps.recordChanged?.(companyId, recordId) } catch { /* the app's own check catches up */ }
  }

  /** A ledger entry was written: its followers hear it (`recordWritten`; never throws into the engine). */
  function wrote(companyId: string, change: RecordChange) {
    try { deps.recordWritten?.(companyId, change) } catch { /* a follower's own failure is its own */ }
  }

  /** An entry written that tells nobody: its readers' signal and its followers only (`tell` adds the notices). */
  function quietly(companyId: string, change: RecordChange) {
    changed(companyId, change.entry.recordId)
    wrote(companyId, change)
  }

  function tell(member: Member, userIds: Array<LedgerValue | undefined>, change: RecordChange) {
    quietly(member.companyId, change)
    // The member's own AI acting: the member did not do it, so they are told too — the notices
    // then keep only what someone else asked of them (`asked`, notifications.md); a person never hears their own act.
    const self = change.entry.actorKind === 'ai'
    const to = [...new Set(userIds.filter((u): u is string => typeof u === 'string' && (self || u !== member.userId)))]
    if (to.length > 0) {
      try { deps.notify(member.companyId, to, change) } catch { /* the 60 s check catches up */ }
    }
  }

  /** The record as answered to the one acting: their reader decides what of a source they see (source-fields.ts); none = none of it. */
  const summaryOf = (records: RecordRepository, id: string, reader: RecordReader | null = null) => recordSummaries(records, records.byIds([id]), undefined, undefined, reader).get(id) as RecordSummary

  return { deps, companyData, transactions, clock, open, fileOf, canRead, placeFolder, stateOf, historyLine, changed, wrote, quietly, tell, summaryOf, roles, useRoles, afterAction, useAfterAction }
}

export type EngineContext = ReturnType<typeof engineContext>
