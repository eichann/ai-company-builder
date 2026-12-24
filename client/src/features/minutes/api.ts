// Received minutes' access to the main process (src/shared/ipc/electron-api.ts):
// small ports, each function taking its port last (default window.electronAPI).
// Main asks the company server with the member's session; nothing here holds minutes text.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { MeetingAutoReadMode } from '../../../../shared/core/minutes'
import type { MeetingFindingsPressKind, MeetingFindingsResult, MeetingAfterResult, MeetingArrivalsResult, MeetingAutoReadResult, MeetingBundleQuestionResult, MeetingCardStateResult, MeetingInviteChoicesResult, MeetingInviteResult, InviteSet, MeetingPressResult, MinutesNoticesResult } from '../../../shared/minutes-app'

/** Watching a company's received minutes: main checks with the server (start, every 10 minutes) while subscribed. */
export type MinutesReads = ElectronPort<'watchMinutes' | 'getMinutesNotices' | 'onMinutesChanged'>
/** Asking the server to look at the member's calendar now (「議事録を確かめる」). */
export type MinutesCheckOutbound = ElectronPort<'checkMinutes'>
/** 「今は読まない」: changes the shared record's state (the server tells the people it names). */
export type MinutesWrites = ElectronPort<'skipMinutes'>
/** A meeting card's 「どのまとまりの会議ですか？」: whether a まとまり may be chosen (the server decides). */
export type MeetingBundleQuestionReads = ElectronPort<'getMeetingBundleQuestion'>
/** 「まとまりはない（社内の会議など）」: the server records the person's choice on the shared meeting. */
export type MeetingNoBundleWrites = ElectronPort<'declineMinutesBundle'>

const NONE: MinutesNoticesResult = { available: false, notices: [] }

/**
 * Follow one company's received minutes: main starts checking for it, and
 * `listener` hears that the notices may have changed (also once at the start).
 * Unsubscribing stops the checking.
 */
export function subscribeMinutes(companyId: string, listener: () => void, reads: MinutesReads = window.electronAPI): () => void {
  let active = true
  const stop = reads.onMinutesChanged(change => { if (active && change.companyId === companyId) listener() })
  void Promise.resolve(reads.watchMinutes(companyId)).catch(() => {}).then(() => { if (active) listener() })
  return () => {
    active = false
    stop?.()
    void Promise.resolve(reads.watchMinutes(null)).catch(() => {})
  }
}

export async function getMinutesNotices(companyId: string, reads: MinutesReads = window.electronAPI): Promise<MinutesNoticesResult> {
  return (await reads.getMinutesNotices(companyId)) ?? NONE
}

export function checkMinutes(companyId: string, outbound: MinutesCheckOutbound = window.electronAPI) {
  return outbound.checkMinutes(companyId)
}

export function skipMinutes(companyId: string, minutesId: string, writes: MinutesWrites = window.electronAPI) {
  return writes.skipMinutes(companyId, minutesId)
}

export async function getMeetingBundleQuestion(companyId: string, meetingId: string, reads: MeetingBundleQuestionReads = window.electronAPI): Promise<MeetingBundleQuestionResult> {
  return (await reads.getMeetingBundleQuestion(companyId, meetingId)) ?? { success: false, error: '表示できませんでした。' }
}

export function declineMeetingBundle(companyId: string, meetingId: string, writes: MeetingNoBundleWrites = window.electronAPI) {
  return writes.declineMinutesBundle(companyId, meetingId)
}

// Meetings for their attendees (minutes.md "Meetings for their attendees"): the banner and the card.
/** The member's meetings of the last days, one meeting for its card, and when they may have changed. */
export type MeetingReads = ElectronPort<'getMeetingArrivals' | 'getMeetingCardState' | 'onRecordsChanged'>
/** ［AI に読ませる］［読まない］ and its 取り消す, 「次から自動で読む」: change the shared meeting (the server tells its people). */
export type MeetingWrites = ElectronPort<'requestMeetingReading' | 'skipMeetingReading' | 'undoTaskAction' | 'setMeetingAutoSeries'>
/** 「許可をし直す」: Google's page opens in the browser, as the settings' button does. */
export type MeetingGoogleWrites = ElectronPort<'connectGoogle'>
/** ［招待する］: shows the meeting to more members — or groups / departments — (never undone), and what it may offer. */
export type MeetingInviteWrites = ElectronPort<'inviteToRecord' | 'getInviteChoices'>

const NO_ARRIVALS: MeetingArrivalsResult = { available: false, items: [] }

export async function getMeetingArrivals(companyId: string, reads: MeetingReads = window.electronAPI): Promise<MeetingArrivalsResult> {
  return (await reads.getMeetingArrivals(companyId)) ?? NO_ARRIVALS
}

export async function getMeetingCardState(companyId: string, meetingId: string, reads: MeetingReads = window.electronAPI): Promise<MeetingCardStateResult> {
  return (await reads.getMeetingCardState(companyId, meetingId)) ?? { success: false, error: '' }
}

/**
 * The meetings may have changed: `records:changed` — once per burst of the push channel's records
 * signals, and when main's received-minutes look found a change no signal had told (so
 * `minutes:changed` and `notifications:changed` would only say the same thing again).
 */
export function onMeetingsMayHaveChanged(companyId: string, listener: () => void, reads: MeetingReads = window.electronAPI): () => void {
  return reads.onRecordsChanged?.((change: { companyId: string }) => { if (change.companyId === companyId) listener() }) ?? (() => {})
}

export async function requestMeetingReading(companyId: string, meetingId: string, expectedVersion: number, writes: MeetingWrites = window.electronAPI): Promise<MeetingPressResult> {
  return (await writes.requestMeetingReading(companyId, meetingId, expectedVersion)) ?? { success: false, error: 'できませんでした。' }
}

/** Whether what follows a read meeting has not begun; `start`: ［もう一度］. */
export type MeetingAfterPort = ElectronPort<'meetingAfter'>

export async function afterMeeting(companyId: string, meetingId: string, start: boolean, port: MeetingAfterPort = window.electronAPI): Promise<MeetingAfterResult> {
  return (await port.meetingAfter(companyId, meetingId, start)) ?? { success: false, error: 'できませんでした。' }
}

/** 「会議で分かったこと」 on the meeting card, and hiding it from the meeting's people (the server decides who may). */
export type MeetingFindingsPort = ElectronPort<'getMeetingFindings' | 'pressMeetingFindings'>

export async function getMeetingFindings(companyId: string, meetingId: string, port: MeetingFindingsPort = window.electronAPI): Promise<MeetingFindingsResult> {
  return (await port.getMeetingFindings(companyId, meetingId)) ?? { success: true, findings: null }
}

export async function pressMeetingFindings(
  companyId: string, meetingId: string, press: MeetingFindingsPressKind, version: string, finding: string, port: MeetingFindingsPort = window.electronAPI,
): Promise<MeetingFindingsResult> {
  return (await port.pressMeetingFindings(companyId, meetingId, press, version, finding)) ?? { success: false, error: 'できませんでした。' }
}

/** Asks the 議事録 feature again (Google merges what was allowed): null, or why not. */
export async function renewMinutesPermission(companyId: string, writes: MeetingGoogleWrites = window.electronAPI): Promise<string | null> {
  const r = await writes.connectGoogle(companyId, ['minutes'])
  return r?.success ? null : (r?.error ?? 'できませんでした。')
}

export async function skipMeetingReading(companyId: string, meetingId: string, expectedVersion: number, writes: MeetingWrites = window.electronAPI): Promise<MeetingPressResult> {
  return (await writes.skipMeetingReading(companyId, meetingId, expectedVersion)) ?? { success: false, error: 'できませんでした。' }
}

/** 取り消す right after ［読まない］: the generic undo of that one entry (the server refuses when something changed since). */
export async function undoMeetingSkip(companyId: string, meetingId: string, version: number, writes: MeetingWrites = window.electronAPI): Promise<string | null> {
  const r = await writes.undoTaskAction(companyId, meetingId, version, version)
  return r?.success ? null : (r?.error ?? 'できませんでした。')
}

/** `auto` null: 「設定に従う」 — the member's 「届いた議事録を AI が自動で読む」 decides for the series. */
export async function setMeetingAutoSeries(companyId: string, meetingId: string, auto: boolean | null, writes: MeetingWrites = window.electronAPI): Promise<string | null> {
  const r = await writes.setMeetingAutoSeries(companyId, meetingId, auto)
  return r?.success ? null : (r?.error ?? 'できませんでした。')
}

export async function inviteToMeeting(
  companyId: string, meetingId: string, memberIds: string[], expectedVersion: number, sets: InviteSet[] = [], writes: MeetingInviteWrites = window.electronAPI,
): Promise<MeetingInviteResult> {
  return (await writes.inviteToRecord(companyId, meetingId, memberIds, expectedVersion, sets)) ?? { success: false, error: 'できませんでした。' }
}

export async function getInviteChoices(companyId: string, meetingId: string, writes: MeetingInviteWrites = window.electronAPI): Promise<MeetingInviteChoicesResult> {
  return (await writes.getInviteChoices(companyId, meetingId)) ?? { success: false, error: 'できませんでした。' }
}

/** 見られる人 of the 案件 a meeting is about to be linked to (said before the link). */
export type MeetingLinkReads = ElectronPort<'getViewers'>

export async function bundleViewers(companyId: string, bundleId: string, reads: MeetingLinkReads = window.electronAPI) {
  const r = await reads.getViewers(companyId, { records: [bundleId] }).catch(() => undefined)
  return r?.success ? r.answer.records[bundleId] ?? null : null
}

/** 「届いた議事録を AI が自動で読む」: the member's own setting, for the suggestion above the meetings (D1-1). */
export type MeetingAutoReadPort = ElectronPort<'getMeetingAutoRead' | 'setMeetingAutoRead'>

export async function getMeetingAutoRead(companyId: string, port: MeetingAutoReadPort = window.electronAPI): Promise<MeetingAutoReadResult> {
  return (await port.getMeetingAutoRead(companyId)) ?? { success: false, error: '' }
}

export async function setMeetingAutoRead(companyId: string, mode: MeetingAutoReadMode, port: MeetingAutoReadPort = window.electronAPI): Promise<MeetingAutoReadResult> {
  return (await port.setMeetingAutoRead(companyId, mode)) ?? { success: false, error: 'できませんでした。' }
}
