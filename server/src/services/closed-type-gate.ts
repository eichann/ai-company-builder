/**
 * The one guarantee that a type a migration keeps 「見るだけ」 takes no content change (records.md "Retired types"):
 * the record repository itself refuses, inside whatever transaction the writer runs. Every write path goes through
 * the company handle's `records`, so a path that forgot to ask (or asked before an await, while the operator's
 * command started a run in another process) still writes nothing — the write throws `ClosedAtWrite` and the
 * transaction rolls back (app.ts answers it as the 409 it carries).
 *
 * The writers' own early checks stay: they answer before any work, in the path's words. This is the backstop.
 *
 * Each write of the port is in one class (`RECORD_WRITE_CLASSES`, an inventory test fails on a method without one):
 * - `content`: what a record says or who it is made for — refused on a closed type.
 * - `location`: where it is, following a rename or a department move — passes (a view-only record never points at
 *   a path that no longer exists).
 * - `narrowing`: fewer readers (a member leaving, a list shortened, an audience given or narrowed) — passes.
 * - `audience`: an audience's subjects; passes when narrowing, refused when widening one a closed record is in.
 * - `company`: the company's settings, type versions, tokens, bookkeeping — no record's content.
 * - `read`: reads.
 * The migration's own writer (the operator's command, cli/type-migration.ts) opens its own handle without this gate.
 */
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { AudienceSubjectRef, RecordRepository } from '../ports/records'
import type { TypeRetirementReason } from '../../shared/core/type-retirement'
import { ClosedAtWrite, featureOffRefusal } from './record-engine/refusals'

export type RecordWriteClass = 'content' | 'location' | 'narrowing' | 'audience' | 'company' | 'read'

export const RECORD_WRITE_CLASSES: Readonly<Record<keyof RecordRepository, RecordWriteClass>> = {
  settings: 'read', setEnabled: 'company', minutesFolder: 'read', setMinutesFolder: 'company', meetingIntake: 'read',
  setMeetingIntake: 'company', meetingBundleDays: 'read', setMeetingBundleDays: 'company',
  typeVersions: 'read', insertTypeVersion: 'company', keepCoreType: 'company', typeCounts: 'read',
  find: 'read', findByPath: 'read', fileRecordsIn: 'read',
  upsert: 'content', markRemoved: 'content', setPlace: 'content',
  giveAudience: 'narrowing', audience: 'read', createAudience: 'company', setAudienceSubjects: 'audience', resolveAudience: 'read',
  addMembers: 'content', addMemberSets: 'content', removeMembers: 'narrowing', forgetMember: 'narrowing',
  meetingSeriesChoices: 'read', setMeetingSeriesChoice: 'company', meetingAutoRead: 'read', setMeetingAutoRead: 'company',
  meetingEvent: 'read', setMeetingEvent: 'company', listedBy: 'read', listedRecordIds: 'read',
  linksFrom: 'read', driveFileFixed: 'read', driveLinkSources: 'read', fileLinksTo: 'read',
  retargetFileLinks: 'location', moveFolder: 'location', placedIn: 'read', linksTo: 'read', replaceLinks: 'content',
  states: 'read', writeState: 'content', uniqueClash: 'read', rebuildUniqueKeys: 'company', ledger: 'read', writtenByRun: 'read', madeByRuns: 'read', appendLedger: 'content',
  noteTurnOpened: 'company', turnOpens: 'read',
  candidates: 'read', allSettled: 'read', removedFrom: 'read', candidatePage: 'read', stateFields: 'read', turnEntries: 'read', newestEntries: 'read', arrivals: 'read', byIds: 'read', requestSources: 'read', requestOfOperation: 'read',
  head: 'read', setHead: 'company', clearHeads: 'company',
  insertAiToken: 'company', takeAskedAction: 'company', aiTokenByHash: 'read', revokeAiToken: 'company',
  revokeConversationAiTokens: 'company', liveAiTokens: 'read', pruneAiTokens: 'company',
  noteHanded: 'company', handedTo: 'read', handedSince: 'read', pruneHanded: 'company',
  problems: 'read', replaceProblems: 'company',
}

type ReasonOf = (companyId: string, type: string) => TypeRetirementReason | null
type ClosedTypes = (companyId: string) => readonly string[]

/** The record repository of one company, refusing content writes on a closed type (see above). */
export function closedTypeGatedRecords(records: RecordRepository, companyId: string, reasonOf: ReasonOf, closedTypes: ClosedTypes): RecordRepository {
  const stop = (type: string | undefined) => {
    if (type === undefined) return
    const refusal = featureOffRefusal({ typeRetirement: reasonOf }, companyId, type)
    if (refusal) throw new ClosedAtWrite(refusal)
  }
  const typeOf = (id: string) => records.byIds([id])[0]?.type
  const subjectKey = (s: AudienceSubjectRef) => `${s.type}:${s.id}`
  return {
    ...records,
    upsert(row) { stop(typeOf(row.id)); stop(row.type); return records.upsert(row) },
    markRemoved(id, at) { stop(typeOf(id)); return records.markRemoved(id, at) },
    setPlace(id, place, at) { stop(typeOf(id)); return records.setPlace(id, place, at) },
    addMembers(id, userIds, by, at) { stop(typeOf(id)); return records.addMembers(id, userIds, by, at) },
    addMemberSets(id, sets, by, at) { stop(typeOf(id)); return records.addMemberSets(id, sets, by, at) },
    replaceLinks(sourceId, links) { stop(typeOf(sourceId)); return records.replaceLinks(sourceId, links) },
    writeState(row, expected) { stop(typeOf(row.recordId)); return records.writeState(row, expected) },
    appendLedger(entry) { stop(typeOf(entry.recordId)); return records.appendLedger(entry) },
    setAudienceSubjects(id, subjects, at, by) {
      const closed = closedTypes(companyId)
      const was = new Set((records.audience(id)?.subjects ?? []).map(subjectKey))
      if (closed.length > 0 && subjects.some(s => !was.has(subjectKey(s)))) {
        for (let after: string | null = null; ;) {
          const page = records.candidatePage({ types: [...closed] }, after, 500)
          const held = page.find(r => r.audience?.id === id)
          if (held) stop(held.type)
          if (page.length < 500) break
          after = page[page.length - 1].id
        }
      }
      return records.setAudienceSubjects(id, subjects, at, by)
    },
  }
}

/** Company handles whose `records` are gated (composition.ts; never the operator's migration command). */
export function closedTypeGatedCompanyData(source: CompanyDataSource, reasonOf: ReasonOf, closedTypes: ClosedTypes): CompanyDataSource {
  return {
    ...source,
    forCompany(companyId: string): CompanyData {
      const handle = source.forCompany(companyId)
      return { ...handle, records: closedTypeGatedRecords(handle.records, companyId, reasonOf, closedTypes) }
    },
  }
}
