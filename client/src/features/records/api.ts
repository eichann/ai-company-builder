// Records' access to the main process (src/shared/ipc/electron-api.ts): reading only.
// Main asks the company server with the member's session; the server answers only what
// the member may read.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { RemovableLink } from '../../../shared/record-views'
import type { ReminderCardAct } from '../../../shared/reminder-views'
import type { ShareTarget } from '../../../shared/share-wider'
import type { OpenLink } from '../../../shared/record-details'

/** A record's card, and the records linked to a file (both read from the company server). */
export type RecordReads = ElectronPort<'getRecordCard' | 'getRecordsForFile'>

export function getRecordCard(companyId: string, recordId: string, reads: RecordReads = window.electronAPI) {
  return reads.getRecordCard(companyId, recordId)
}

/** Opening the original outside ACB: their own permission decides there. */
export type OutsideLinks = ElectronPort<'openExternal'>

/**
 * The service's own desktop app first when the link has one (owner FB 2026-12-02: not the browser that then hands
 * over); main refuses it when no app on this computer takes it, and the web page opens instead.
 */
export async function openOutside(link: Pick<OpenLink, 'url' | 'appUrl'>, links: OutsideLinks = window.electronAPI) {
  if (link.appUrl) {
    const inApp = await links.openExternal(link.appUrl).catch(() => null)
    if (inApp?.success) return inApp
  }
  return links.openExternal(link.url)
}

/** `companyPath`: the file's path inside the company folder (`営業部/見積.md`). */
export function getRecordsForFile(companyId: string, companyPath: string, reads: RecordReads = window.electronAPI) {
  return reads.getRecordsForFile(companyId, companyPath)
}

/** Taking a link between records off from 「つながっているもの」, and 取り消す right after (the server decides). */
export type RecordLinkChanges = ElectronPort<'unlinkRecordFromRecord' | 'undoTaskAction'>

export function unlinkRecord(companyId: string, link: RemovableLink, changes: RecordLinkChanges = window.electronAPI) {
  return changes.unlinkRecordFromRecord(companyId, link.source, { link: link.link, target: link.target, expectedVersion: link.sourceVersion })
}

/** Undoes ledger entry `version` of `recordId` (the record's version is that entry's). */
export function undoRecordChange(companyId: string, recordId: string, version: number, changes: RecordLinkChanges = window.electronAPI) {
  return changes.undoTaskAction(companyId, recordId, version, version)
}

/**
 * A 来た連絡's ［済んだ］ / ［取り込まない］ (owner FB #20), a 案件・プロジェクト's ［終える］ / ［やめる］ … (owner FB #30):
 * the type's action at the version shown, with the reason and the values the member gave (the server decides).
 */
export type RecordActions = ElectronPort<'actOnTask'>

export function actOnRecord(companyId: string, recordId: string, action: string, expectedVersion: number, extra: { note?: string; args?: Record<string, string | number | boolean | null>; loseSight?: true } = {}, writes: RecordActions = window.electronAPI) {
  return writes.actOnTask(companyId, recordId, { action, expectedVersion, ...extra })
}

/**
 * 「部署・全社に出す」 on an owner-only record (a 案件・プロジェクト, a 決めたこと…; records.md "Owner-only records"): a
 * department's readers or the whole company, at the version shown. The `tasks:` channels take any record id; the
 * server decides who may and where. Never undone. null = shown, else the server's words.
 */
export type RecordShareWrites = ElectronPort<'shareTask' | 'shareTaskToCompany'>

export async function shareRecord(companyId: string, recordId: string, target: ShareTarget, expectedVersion: number, writes: RecordShareWrites = window.electronAPI): Promise<string | null> {
  const r = 'company' in target ? await writes.shareTaskToCompany(companyId, recordId, expectedVersion) : await writes.shareTask(companyId, recordId, target.folder, expectedVersion)
  return r.success ? null : r.error
}

/**
 * 参加者 of a 非公開 案件・プロジェクト (records.md "Private 案件・プロジェクト"): who reads its private folder
 * (the full list only for those who may change it), the company's members to add, and the change itself.
 * A person's press only (never the chat).
 */
export type ParticipantPorts = ElectronPort<'getPrivateFolderMembers' | 'setPrivateFolderMembers' | 'getMyPrivateFolders' | 'getPrivateFolderCreateContext'>

export function participantPorts(ports: ParticipantPorts = window.electronAPI) {
  return {
    members: (companyId: string, scopeId: string) => ports.getPrivateFolderMembers(companyId, scopeId),
    setMembers: (companyId: string, scopeId: string, input: { viewers: string[]; editors: string[] }) => ports.setPrivateFolderMembers(companyId, scopeId, input),
    readable: (companyId: string) => ports.getMyPrivateFolders(companyId),
    companyMembers: (companyId: string, path: string) => ports.getPrivateFolderCreateContext(companyId, path),
  }
}

/** 「任せた催促」 of a record, the member's own, and their presses on it (null: done, else why not). */
export type RecordReminderCalls = ElectronPort<'getRecordReminders' | 'actOnRecordReminder'>
export const getRecordReminders = (companyId: string, recordId: string, calls: RecordReminderCalls = window.electronAPI) => calls.getRecordReminders(companyId, recordId)
export const actOnRecordReminder = (companyId: string, recordId: string, act: ReminderCardAct, calls: RecordReminderCalls = window.electronAPI) => calls.actOnRecordReminder(companyId, recordId, act)

/** ［状況を見る］ and the press that confirms the place it was read from; ［開いてログインする］ opens the site's window. */
export type SiteLooks = ElectronPort<'lookOnSite' | 'keepSeenOnSite' | 'openBrowserSite'>
export const siteLooks = (): SiteLooks => window.electronAPI
