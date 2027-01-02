/**
 * The notices (知らせ, stage 2 S5, `.claude/rules/notifications.md`; contract
 * `shared/types/notifications.ts`): what happened that concerns a member —
 * a task they asked for was completed, their approval request was answered,
 * a due they set was pushed back… — kept per company × member on the server
 * with the read state, so the member's PCs agree.
 *
 * - Written at the engine's existing notify points (`recordChange`, wired in
 *   composition.ts next to the push channel): only kind, record, version and
 *   actor. No value, title or note is stored.
 * - The text is built when the member reads, and only for a record they can
 *   read NOW (`recordReader`): a member who lost access sees nothing of it.
 * - Overdue (A-2: to the requester, once per due, the next business morning
 *   in company time) and a stuck AI turn (C-18: 24 h, to the requester, once
 *   per version) are written by the server clock (`sweep`, services/
 *   server-clock.ts); the same rule runs when the member reads, as a safety
 *   net — the dedupe keys make the two meet once.
 * - Noticing one's own turn without Slack (owner decision 2026-11-03): being
 *   asked (`asked`, on every person's assignment and on the AI's hand-over of
 *   what someone asked, once per assignment), the business morning's
 *   「今日のあなたの番」 (`morning_summary`, the clock, once per member and
 *   business day, counts only — built when read) and a due on the next
 *   business day (`due_tomorrow`, the clock, to the assignee, once per due
 *   value). Fresh ones carry `desktop`: the app's Mac notification.
 * - A state that lasted longer than its type's `waits` say (`state_waiting`, the clock, in working hours): to the
 *   people the wait names, once per entry into the state (services/type-waits.ts finds them).
 * - An AI's automatic change (`ai_changed`, owner decision 2026-11-06): a plugin
 *   operation the AI ran that was applied without approval tells the record's
 *   assignee (also when it was their own AI) what changed, why and how to undo
 *   it; the morning summary lists the ones not yet 確かめた (`aiChangesToCheck`).
 * - The push channel carries only `{ kind: 'notifications', version }`, a
 *   fresh value: the app asks again; it never acts on the signal.
 */
import type { HiddenFrom } from './record-switch-notices'
import { isNotificationKind, JOB_OCCURRENCE_NOTIFICATION_KINDS, NOTIFICATION_DEFAULTS, NOTIFICATION_KINDS, NOTIFICATION_LIST_MAX, NUDGE_REFUSALS, RECORDLESS_NOTIFICATION_KINDS } from '../../shared/types/notifications'
import type { NotificationItem, NotificationKind, NotificationList, NotificationSettings, NudgeResult } from '../../shared/types/notifications'
import { companyNow, companyTimeMs, DEFAULT_COMPANY_TIME_ZONE, OVERDUE_NOTICE_HOUR } from '../../shared/core/calendar'
import { jobOutcomeWords, jobStopCauseText } from '../../shared/core/job-words'
import { isJobStopCause } from '../../shared/core/jobs'
import type { LedgerEntry, LedgerValue } from '../../shared/core/record-ledger'
import { aiTurnStates, implementsInterface, noTurnStates, type FieldDef, type TypeDefinition } from '../../shared/core/record-types'
import { parseYen, yenText } from '../../shared/core/money'
import { addDays, isBusinessDay, nextBusinessDay } from '../../shared/core/business-days'
import { acceptanceOf, CLOCK_ACTOR, INBOX_ACTIONS, INBOX_ACTOR, INTAKE_UNSURE_STATE, MESSAGE_TYPE, messageOriginLinks, startsAiTurn, WAIT_OVER_ACTION, waitCameBack } from '../../shared/core/core-types'
import { restingTask, turnTiming } from '../../shared/core/turn-timing'
import { MEETING_ARRIVED_STATE, MEETING_ATTENDEES_ACTION, MEETING_TYPE } from '../../shared/core/minutes'
import { noticeSettled, type NoticeSubjectNow } from '../../shared/core/notification-settle'
import { FEATURE_OFF } from '../../shared/core/features'
import { TYPE_RETIREMENT_WORDS, type TypeRetirementReason } from '../../shared/core/type-retirement'
import type { AccountDirectory } from '../ports/accounts'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { NotificationRow, NoticesTogether, ToldOutside } from '../ports/notifications'
import type { RecordAccessRow, RecordRow } from '../ports/records'
import type { AbsenceCover } from '../../shared/core/absences'
import { hasFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { recordReader, type ConcernedReading } from './record-access'
import type { RecordChange } from './record-engine'
import { currentTypes } from './record-index'
import { waitingFor } from './records'
import { stuckTurns, type StuckTurn } from './stuck-turns'
import { passedWaits } from './type-waits'
import { logError, logId } from '../lib/error-log'
import { dayOfWaitsKey, isWaitsBeforeKey, waitDateField, waitOfNotice, waitsBeforeText, waitsOfDayText, waitTellings, waitText, type WaitTelling } from '../../shared/core/type-waits'
import { createNoticeMarks } from './notice-marks'
import { companyRestoredText } from './outside-words'
import { pushRefusedReasonOf, type PushLimitSettings } from './push-limits'
import { sizeText } from '../../shared/core/push-limits'
import type { Role } from '../../shared/core/roles'


/**
 * The mark (`action`) of a stop notice brought back once because its chain stayed stopped (`job_chain_stopped`, jobs.md
 * "A stopped chain"; services/job-events.ts `remindStoppedChains`): this build words it 「止まったままです」. A build
 * that does not know it reads the row as the stop notice it always was.
 */
export const CHAIN_STOP_REMINDED = 'reminded'

export interface NotificationServiceDeps {
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  accounts: Pick<AccountDirectory, 'byIds'>
  /** Tell these members their notices changed (push channel: kind + a fresh version only). */
  push: (companyId: string, userIds: string[]) => void
  /**
   * `job_paused`: the job's name when the member may read it now (owner / admin), else null (jobs.md); its state now
   * (settled once it runs again: `shared/core/notification-settle.ts`; absent → never settled). Absent → never shown.
   */
  jobNoticeOf?: (member: Member, jobId: string) => { name: string; state?: string } | null
  /**
   * An occurrence's notice (`job_expired` / `job_skipped` / `job_failed`, jobs.md "Notices"): the job's
   * name as the member may see it (owner / admin, or its responsible person: 「自動の仕事」 when a place it
   * names is not theirs to read), the occurrence's slot and code — null when the member may not see the
   * job now. Absent → never shown. `state`: the occurrence's now (settled once it ran afterwards; absent → never settled).
   */
  jobOccurrenceNoticeOf?: (member: Member, jobId: string, occurrenceId: string) => { name: string; dueSlot: string; outcomeCode: string | null; state?: string; actingUserId?: string | null } | null
  /** 「止まっています」 (`job_chain_stopped`, stage 4a ①): the job's name and the cause as the member may read it, while that stop stands; else null — also for anyone but the responsible person who does not read the stop's record now (D7 = A). */
  jobChainStoppedOf?: (member: Member, jobId: string, at: string) => { name: string; why: string } | null
  /** 「1日の上限を超えた」 (`job_day_limit`, 4b-4 PR2): the set watch's name while the member is its approved version's responsible person; else null. */
  jobDayLimitOf?: (member: Member, jobId: string) => { name: string } | null
  /**
   * 「…では、たたき台を作りませんでした」 (`job_set_declined`, 4b-4 PR3): the meeting's title and the reason's words while the member is
   * that occurrence's responsible person and reads the meeting now (I8); else null — not shown at all. Absent → never shown.
   */
  jobSetDeclinedOf?: (member: Member, jobId: string, occurrenceId: string) => { meeting: string; reason: string } | null
  /**
   * 「受け取りが要ります」 (`job_accept_needed`, jobs.md "The acceptance notice"): the job's name while the
   * version still waits for this member's acceptance, else null (not shown). Absent → never shown.
   */
  jobAcceptNoticeOf?: (member: Member, jobId: string, version: number) => { name: string; contentChanged: boolean; choosesPlace?: boolean } | null
  /**
   * 「自動の仕事の案が届いています」 (`job_proposal`, jobs.md "Member proposals"): the proposed job's name while the proposal
   * still waits and the reader is an owner / admin, else null. Absent → never shown.
   */
  jobProposalNoticeOf?: (member: Member, proposalId: string) => { name: string } | null
  /**
   * 「自動の仕事の案が差し戻されました」 (`job_proposal_returned`): the job's name (as the proposer may read it) and the fixed reason's
   * words, while the reader is the proposer and it is returned, else null. Absent → never shown.
   */
  jobProposalReturnedOf?: (member: Member, proposalId: string) => { name: string; reason: string } | null
  /**
   * 「ブラウザ操作」's site changed shape (`browser_shape_changed`, agent-browser.md "The strict read's notice"): the text
   * built from the stored names and counts while the member is an owner / admin, else null (not shown). Absent → never shown.
   */
  browserShapeNoticeOf?: (member: Member, dedupeKey: string | null) => string | null
  /**
   * 「ブラウザ操作」: the member's registered PC was made usable (`browser_pc_ready`, services/browser-devices.ts
   * `readyNoticeText`): its words for the member now, or null (not shown). Absent → never shown.
   */
  /** 「サイトを使えるようにする」 (`browser_shape_changed`, services/browser-access-requests.ts `notice`): the request a screen opens from it. Absent → none. */
  browserAccessNoticeOf?: (member: Member, dedupeKey: string | null) => NotificationItem['browserAccess'] | null
  /** Before the member's notices are read: the waiting requests they may decide have one (`noticesFor`). Absent → nothing. */
  browserAccessNoticesFor?: (member: Member) => void
  browserPcReadyNoticeOf?: (member: Member, dedupeKey: string | null) => string | null
  /** Whether what follows a meeting still has not begun, for this reader (services/plugins/plugin-steps.ts). Absent → not known. */
  stillNotStarted?: (member: Member, meetingId: string) => boolean
  /** 「ブラウザ操作」 waits for the member's sign-in (`browser_login_waiting`, services/browser-runs.ts `loginWaits`), or null (not shown). Absent → never shown. */
  browserLoginWaitNoticeOf?: (member: Member, dedupeKey: string | null) => string | null
  /** 任せた催促 (`entrusted_reminder`, services/mail/entrusted-reminders.ts `noticeText`): its words for the member now, or null (not shown). Absent → never shown. */
  reminderNoticeOf?: (member: Member, dedupeKey: string | null) => string | null
  /** 見守り (`site_watch`, services/site-watches.ts `notice`): its words for the member now, and the やること it opens. Absent → never shown. */
  watchNoticeOf?: (member: Member, dedupeKey: string | null) => { text: string; recordId: string } | null
  /** A connector whose key its service refuses (`connection_broken`, services/plugins/plugin-key-refusals.ts): its words while it stands, or null (not shown). Absent → never shown. */
  keyRefusedNoticeOf?: (member: Member, dedupeKey: string | null) => string | null
  /** 「OK を省く」 (`ok_waiver`, services/ok-waivers.ts `noticeText`): its words for the member now, or null (not shown). Absent → never shown. */
  okWaiverNoticeOf?: (member: Member, dedupeKey: string | null) => string | null
  /** A plugin's step that did not start, or stopped, on what arrived from outside (`step_not_started`, services/plugins/step-arrivals.ts `noticeText`), or null (not shown). Absent → never shown. */
  stepNotStartedNoticeOf?: (member: Member, dedupeKey: string | null) => string | null
  /** An AI's question whose turn is the member's (`run_question`, services/run-questions.ts): its words and which question, or null (not shown). Absent → never shown. */
  runQuestionNoticeOf?: (member: Member, dedupeKey: string | null) => { questionId: string; text: string } | null
  /** The member's role in the company, or null (a notice goes only to someone who reads the record). */
  roleOf: (companyId: string, userId: string) => Role | null
  /** The company's time zone for a due without one (records.md "Due with a time"); Japan by default. */
  timeZoneOf?: (companyId: string) => string
  /** The company's own days off (`YYYY-MM-DD`, task settings): an overdue notice waits for a business morning. */
  holidaysOf?: (companyId: string) => string[]
  /**
   * The display names of the company's connectors (`outsideName`): `company_restored` names them as the work outside
   * to check (`companyRestoredText`, deployment.md "After a restore"). Absent or none → 「つなぎ先」.
   */
  connectorNamesOf?: (companyId: string) => string[]
  /**
   * The display name of the outside system a business plugin's operation wrote to (`outsideLabel`: its connector's
   * `outsideName`), or null: `ai_changed` says where the AI wrote (「顧客の台帳」). Absent → not said.
   */
  outsideLabelOf?: (companyId: string, pluginId: string) => string | null
  /**
   * The labels of a business plugin's company spreadsheets that already hold this version of the record
   * (services/sheet-copies.ts `writtenAt`): `ai_changed` names them after the outside system. Absent → none named.
   */
  sheetsWrittenOf?: (companyId: string, pluginId: string, recordId: string, version: number, fields: readonly string[], everyoneReadsMemo: Map<string, boolean>) => string[]
  /** The limits on receiving a push in force (lib/config.ts `pushLimits`): `push_refused` says them. Absent → no numbers. */
  pushLimits?: () => PushLimitSettings
  /**
   * Stage 3 (E-26): Slack DMs for important notices plug in here
   * (services/slack-notices.ts, wired in composition.ts) — called with the
   * notices just written (no text: kind, record, member), whatever the bell's
   * kind switches: the DM is about 「あなたの番」 (like the Mac notification)
   * and has its own switch (Slack's 知らせの DM). Must not block.
   */
  /** `how`: absent, they go as they are (just written, of one record). */
  outside?: (companyId: string, rows: NotificationRow[], how?: ToldOutside) => void
  /**
   * Absence and the delegate (records.md "Absence and the delegate";
   * services/absences.ts, the one resolution point): who covers an absentee
   * today, whom a stop is told to (the managers of their departments) and
   * today's absences (the clock's check). Nobody is absent without them.
   */
  coverOf?: (companyId: string, userId: string) => AbsenceCover | null
  managersOf?: (companyId: string, userId: string) => string[]
  activeAbsences?: (companyId: string) => Array<{ userId: string; delegateId: string }>
  /** Every member of the company (the morning summary is per member). None without it: no summary. */
  membersOf?: (companyId: string) => string[]
  /** Whom the member covers today (their 「あなたの番」 holds those items too; services/absences.ts). */
  actsFor?: (companyId: string, userId: string) => string[]
  /**
   * 「使う機能」 (records.md "Features on and off"): is this notice turned off with its feature — a kind
   * the feature owns (`minutes_arrived`, the inbox's kinds), or any notice about a record whose type's
   * feature is off (「見るだけ」)? Such a notice is never written. Absent → every notice is written.
   */
  noticeOff?: (companyId: string, kind: string, recordType: string | null) => boolean
  /**
   * Why a migration keeps a type 「見るだけ」 now, or null (records.md "Retired types"): a nudge about such a record is
   * refused in the migration's words. Absent → never.
   */
  typeRetirement?: (companyId: string, type: string) => TypeRetirementReason | null
  /**
   * The recipient's own 「画面に出す物」 (tasks.md "Each member's record switches"; services/record-switch-notices.ts): is this
   * notice about a record of a kind they do not have shown? Asked once per set of notices; its answer for each recipient, so nobody else's notice changes.
   * Absent → never.
   */
  hiddenFrom?: (companyId: string) => HiddenFrom
}

/** A record id's type (ids start with their type: `<type>-<token>`, shared/core/records.ts), or null. */
const typeOfRecordId = (recordId: string): string | null => {
  const i = recordId.lastIndexOf('-')
  return recordId === '' || i <= 0 ? null : recordId.slice(0, i)
}

/** Why an absentee's item reaches nobody (a `delegate_stopped` notice's dedupe key ends with it). */
type StopReason = 'cannot-read' | 'delegate-absent'

/** An overdue notice is written from this hour (company time) of the first business day after the due's day (A-2; `shared/core/calendar.ts`). */
export { OVERDUE_NOTICE_HOUR }

/**
 * The latest business morning that has begun (`YYYY-MM-DD`): today when it is
 * a business day and OVERDUE_NOTICE_HOUR has come, else the business day
 * before. A due whose day is before it has had its morning: notify (A-2,
 * 「翌朝」 — after a Friday or before a holiday, the next business day's).
 */
export function overdueMorning(nowMs: number, timeZone: string, holidays: string[]): string {
  const now = companyNow(nowMs, timeZone)
  let day = now.slice(0, 10)
  if (isBusinessDay(day, holidays) && Number(now.slice(11, 13)) >= OVERDUE_NOTICE_HOUR) return day
  // A year has at most ~130 days off; 400 steps cannot be reached by valid input.
  for (let i = 0; i < 400; i++) {
    day = addDays(day, -1)
    if (isBusinessDay(day, holidays)) return day
  }
  return day
}

/**
 * When a request still waiting for acceptance is reported to its requester:
 * the same time of day on the first business day after the day it began to
 * wait (company time; weekends, Japanese holidays and the company's own days
 * off skipped) — 「1営業日たっても引き受けられていない」. `waitingSince` is the
 * company's local `YYYY-MM-DDTHH:MM`; so is the answer (they compare as text).
 */
export function acceptanceReminderAt(waitingSince: string, holidays: string[]): string {
  return `${nextBusinessDay(waitingSince.slice(0, 10), new Set(holidays))}T${waitingSince.slice(11, 16)}`
}

/**
 * 「今日のあなたの番」 (owner decision 2026-11-03): written from this time of a
 * business morning (company time) by the server clock, and not after
 * MORNING_SUMMARY_UNTIL — a server that was down all morning skips the day
 * rather than greet the member in the evening. The app shows it as a Mac
 * notification only until then too (it opened late: no stale greeting).
 */
export const MORNING_SUMMARY_FROM = '08:30'
export const MORNING_SUMMARY_UNTIL = '15:00'
/** 「明日が期限」 is written from this time of the last business day before the due's day. */
export const DUE_TOMORROW_FROM = '09:00'
/** Being asked shows as a Mac notification only this long after it happened (an app opened days later stays quiet). */
export const ASKED_DESKTOP_FRESH_MS = 12 * 60 * 60_000

/**
 * The due days a 「明日が期限」 notice is written for today (`YYYY-MM-DD`,
 * company time): today is a business day and the due's day is after today
 * but not after the next business day — the due's eve, or, when the days
 * before the due are off (a Monday due, a due on a holiday), the last
 * business day before it. Null on a day off. `[from, toExclusive)` compare
 * as text with a date or a date + time due.
 */
export function dueTomorrowDays(today: string, holidays: string[]): { from: string; toExclusive: string } | null {
  if (!isBusinessDay(today, holidays)) return null
  return { from: addDays(today, 1), toExclusive: addDays(nextBusinessDay(today, new Set(holidays)), 1) }
}

/** Notices older than this are forgotten (when the member next reads). */
export const NOTIFICATION_KEEP_DAYS = 90
/** An AI turn that has not moved for this long is reported to the requester (C-18). */
export const AI_TURN_STUCK_MS = 24 * 60 * 60_000

/** The key of the morning's notice to the person whose AI's turns are stuck (`writeStuckTurns`), then the day; a requester's is per record. */
const STUCK_MORNING = 'ai_turn_stuck:morning:'

/** Rows read per member before the kind and read filters (the list shows NOTIFICATION_LIST_MAX). */
const ROWS_READ = 500
/** Requests looked at per member for the computed notices. */
const MAX_COMPUTED_CANDIDATES = 2000

const READ_IDS_MAX = 200
const BAD_NUDGE = 'Send { recordId, to }'
/** A record id as the API takes it (`<type>-<token>`, shared/core/records.ts) and a member id; anything else is a bad request. */
const NUDGE_RECORD_ID = /^[a-z][a-z0-9_]{0,39}-[0-9a-z]{6,32}$/
const NUDGE_USER_ID = /^[A-Za-z0-9_-]{1,100}$/
/** A nudge shows as a Mac notification only this long after it was sent (like being asked). */
export const NUDGE_DESKTOP_FRESH_MS = 12 * 60 * 60_000
const BAD_READ = 'Send { ids: [notice ids] } (up to 200) or { all: true }'
const BAD_SETTINGS = 'Send { kinds: { <kind>: true | false } }'

const str = (v: LedgerValue | undefined): string | null => (typeof v === 'string' && v !== '' ? v : null)

/** The company's local date and time now (`shared/core/calendar.ts`; kept exported here for its callers). */
export { companyNow }

/** The codes the fixed sentence below already says (the やること could not be made). */
const TASK_CODES = new Set(['RECORDS_OFF', 'TASK_NOT_CREATED'])

/** An occurrence's notice (jobs.md "Notices"), built when read: the job's name, the slot and why. */
export function jobOccurrenceText(kind: string, occ: { name: string; dueSlot: string; outcomeCode: string | null }): string {
  const at = dueText(occ.dueSlot)
  if (kind === 'job_expired') return `自動の仕事「${occ.name}」の${at}の回は、期限までに動かなかったため見送りました`
  // A meeting not linked to exactly one record of a step's type (2c): said in its own words; every other skip is an absence.
  if (kind === 'job_skipped' && occ.outcomeCode === 'STEP_ABOUT_UNCLEAR') return `自動の仕事「${occ.name}」の${at}の回：${jobOutcomeWords(occ.outcomeCode)}`
  if (kind === 'job_skipped') return `自動の仕事「${occ.name}」の${at}の回は、責任者が不在のため見送りました（代わりの人は動かしません）`
  // A failure the run reached (RUN_FAILED, TIME_LIMIT, …) is said in its own words; a missing or unknown code keeps the old sentence.
  const reason = occ.outcomeCode && !TASK_CODES.has(occ.outcomeCode) ? jobOutcomeWords(occ.outcomeCode) : null
  if (reason) return `自動の仕事「${occ.name}」の${at}の回：${reason}`
  const why = occ.outcomeCode === 'RECORDS_OFF' ? '記録の機能がオフのため、やることを作れませんでした' : 'やることを作れませんでした'
  return `自動の仕事「${occ.name}」の${at}の回：${why}。管理者に確かめてください`
}

/** `2026-11-05` → 11月5日, `2026-11-05T15:00` → 11月5日 15:00. */
function dueText(due: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?$/.exec(due)
  if (!m) return due
  return `${Number(m[2])}月${Number(m[3])}日${m[4] ? ` ${m[4]}` : ''}`
}

/** An action's label in the past tense (完了にする → 完了にしました), or null when unsure. */
function pastTense(label: string): string | null {
  if (label.endsWith('する')) return `${label.slice(0, -2)}しました`
  if (/[えけせてねへめれげぜでべ]る$/.test(label)) return `${label.slice(0, -1)}ました`
  if (label.endsWith('す')) return `${label.slice(0, -1)}しました`
  return null
}

/**
 * Which kind of notice an entry is for this member (the owner's kinds, E-25).
 * Generic over types: final states and the `request` fields decide, plus the
 * core `approval` type's results.
 */
export function noticeKind(userId: string, change: RecordChange, final: ReadonlySet<string>): NotificationKind {
  const { entry, fields, type } = change
  const stateChanged = entry.fromState !== entry.toState
  // The server clock moved a wait that is over to the follow-up's turn (on by default).
  if (entry.action === WAIT_OVER_ACTION && entry.actorId === CLOCK_ACTOR.id) return 'wait_over'
  // The inbox (inbox.md): their reply came; a message's owner is asked to decide (確認待ち).
  if (entry.action === INBOX_ACTIONS.replyArrived && entry.actorId === INBOX_ACTOR.id) return 'reply_arrived'
  if (type === 'interaction' && stateChanged && entry.toState === INTAKE_UNSURE_STATE) return 'intake_unsure'
  // The mailbox (inbox.md "Mail archived in the mailbox"): closed here because it left the inbox there;
  // archived there because it was closed here. Each with ［元に戻す］.
  if (type === 'interaction' && entry.actorId === INBOX_ACTOR.id && entry.action === INBOX_ACTIONS.leftInbox) return 'mail_left_inbox'
  if (type === 'interaction' && entry.actorId === INBOX_ACTOR.id && entry.action === INBOX_ACTIONS.archivedThere) return 'mail_archived'
  // A meeting time her reply settled, put on her own calendar (inbox.md "A meeting time settled by her reply"), with ［元に戻す］.
  if (type === 'interaction' && entry.actorId === INBOX_ACTOR.id && entry.action === INBOX_ACTIONS.calendarAdded) return 'calendar_added'
  // None put: something else of hers was over that time by then (a line only; nothing to undo).
  if (type === 'interaction' && entry.actorId === INBOX_ACTOR.id && entry.action === INBOX_ACTIONS.calendarConflict) return 'calendar_not_added'
  if (type === 'approval' && stateChanged && entry.fromState !== null && str(fields.requested_by) === userId) return 'approval_result'
  // What the member asked was accepted (引き受ける, or accepted by itself on a change): the assignee's turn now.
  const acceptance = acceptanceOf(type)
  if (acceptance && stateChanged && entry.fromState === acceptance.state && entry.toState !== null && acceptance.working.includes(entry.toState) &&
    str(fields.requested_by) === userId && str(fields.assignee) !== userId) return 'request_accepted'
  if (stateChanged && entry.toState !== null && final.has(entry.toState)) {
    if (entry.changes.some(c => c.field === 'ok_by' && c.after === userId)) return 'ok_completed'
    if (str(fields.requested_by) === userId) return 'request_done'
  }
  // What the member asked came back to them (受けられない): not final, but now their turn again.
  if (stateChanged && str(fields.requested_by) === userId && str(fields.next_actor) === userId && str(fields.assignee) !== userId) return 'request_returned'
  if (str(fields.requested_by) === userId && entry.changes.some(c => c.field === 'due')) return 'due_changed'
  return 'others'
}

/**
 * Whether this entry asks `userId` something (`asked`, owner decision
 * 2026-11-03): a request type's entry that leaves them its assignee in a
 * person's turn, and either made them the assignee (a create, an `assign`) or
 * handed it over from a turn that told nobody (the AI's preparation, a
 * proposal: `noTurnStates`). The asker is the requester (else whoever made
 * them the assignee), never themselves. `since` is the version of the entry
 * that made them the assignee: one notice per assignment (dedupe key), so a
 * hand-over after a create that already told them tells nothing more.
 */
export function askedOf(userId: string, change: RecordChange, def: TypeDefinition | undefined, ledger: () => LedgerEntry[]): { asker: string; since: number } | null {
  if (!def || !implementsInterface(def, 'work')) return null
  const { entry, fields } = change
  if (str(fields.assignee) !== userId || entry.toState === null) return null
  const quiet = noTurnStates(def)
  if (quiet.has(entry.toState)) return null
  const madeAssignee = entry.changes.some(c => c.field === 'assignee' && c.after === userId)
  const handedOver = entry.fromState !== null && entry.fromState !== entry.toState && quiet.has(entry.fromState) && !def.final.includes(entry.fromState)
  if (!madeAssignee && !handedOver) return null
  let since = entry.version
  let assignedBy: string | null = entry.actorId
  if (!madeAssignee) {
    const set = [...ledger()].reverse().find(e => e.changes.some(c => c.field === 'assignee' && c.after === userId))
    if (!set) return null
    since = set.version
    assignedBy = set.actorId
  }
  const asker = str(fields.requested_by) ?? assignedBy
  return asker === null || asker === userId ? null : { asker, since }
}

/**
 * 「議事録が届きました」 (minutes.md "Meetings for their attendees"): a meeting recorded in
 * `arrived`, or attendees joining it while it is still there. The minutes service names the
 * meeting's people; only those who read it get it (members-only: its list).
 */
export function minutesArrivedOf(change: RecordChange): boolean {
  return change.type === MEETING_TYPE && change.entry.toState === MEETING_ARRIVED_STATE &&
    (change.entry.action === 'create' || change.entry.action === MEETING_ATTENDEES_ACTION)
}

/**
 * Whether this entry is the member's own AI giving them a request it made from a message that came
 * in (`from_message`, owner FB #13: the AI turned a mail into the owner's task and nobody was told,
 * since the actor was "the owner"). Narrow on purpose: the AI made the record (its create entry is
 * the member's AI), the record names a message as its origin (`messageOriginLinks`), and this
 * entry leaves the member its assignee in a person's turn — at the create, or when the AI hands
 * its preparation over (`noTurnStates`). Not a person's own create, not the AI's other actions;
 * what someone else asked of them stays `asked`. Once per record (dedupe key).
 */
export function fromMessageOf(userId: string, change: RecordChange, def: TypeDefinition | undefined, ledger: () => LedgerEntry[], originIds: (names: string[]) => string[]): boolean {
  if (!def || !implementsInterface(def, 'work')) return false
  const { entry, fields } = change
  if (entry.actorKind !== 'ai' || entry.actorId !== userId || str(fields.assignee) !== userId || entry.toState === null) return false
  const quiet = noTurnStates(def)
  if (quiet.has(entry.toState)) return false
  const handedOver = entry.fromState !== null && entry.fromState !== entry.toState && quiet.has(entry.fromState) && !def.final.includes(entry.fromState)
  if (entry.action !== 'create' && !handedOver) return false
  const made = entry.action === 'create' ? entry : ledger().find(e => e.action === 'create')
  if (!made || made.actorKind !== 'ai' || made.actorId !== userId) return false
  const names = messageOriginLinks(def)
  return names.length > 0 && originIds(names).length > 0
}

/**
 * Whether this entry is the member's own AI completing their task because their reply finished it
 * (`replied_done`, owner FB #19; the inbox's reply check, `INBOX_ACTIONS.repliedDone`): their AI is
 * the actor, they are the assignee, it reached a final state. The notice carries the entry's version,
 * so the app's ［元に戻す］ undoes exactly it.
 */
export function repliedDoneOf(userId: string, change: RecordChange, final: ReadonlySet<string>): boolean {
  const { entry, fields } = change
  return entry.action === INBOX_ACTIONS.repliedDone && entry.actorKind === 'ai' && entry.actorId === userId
    && str(fields.assignee) === userId && entry.toState !== null && final.has(entry.toState)
}

/**
 * Whether this entry is an AI's automatic change of a record `userId` is the assignee of
 * (`ai_changed`, owner decision 2026-11-06: 「モノは AI が自動で変え、人に知らせて［元に戻す］を出す」):
 * a plugin operation's confirmed write (`receipt.kind: written`, its operation id) whose actor is an
 * AI and that nobody approved (`receipt.approvedBy` absent — an approved one is the approver's
 * decision, told as `approval_result`). The member is told even when the AI was their own (an
 * automatic step ran with nobody there). Only the assignee, and only while they can read the record
 * (`recordChange`'s check). Once per operation (dedupe key `ai_changed:<operation id>`).
 */
export function aiChangedOf(userId: string, change: RecordChange): string | null {
  const { entry, fields } = change
  const receipt = entry.receipt
  if (entry.actorKind !== 'ai' || !receipt || receipt.kind !== 'written' || typeof receipt.operationId !== 'string' || receipt.approvedBy) return null
  return str(fields.assignee) === userId ? receipt.operationId : null
}

/**
 * Whether this entry is an AI starting its work on a record `userId` is the assignee of (`ai_started`,
 * 「AI が読み始めました」): an AI moved it into a state where only the AI acts (its 「AI の番」 —
 * 「商談のあと」 of a deal after the minutes were read). Told although the AI was their own (nobody asked it there and
 * then); a person moving it there did that themselves (others hear of it as before). What the AI then changes comes on
 * the same row (`ai_changed`). Once per entry (dedupe key `ai_started:<record>:<version>`).
 */
export function aiStartedOf(userId: string, change: RecordChange, def: TypeDefinition | undefined): boolean {
  const { entry, fields } = change
  return entry.actorKind === 'ai' && def !== undefined && startsAiTurn(def, entry.fromState, entry.toState) && str(fields.assignee) === userId
}

/**
 * Where the AI's turn of each of the member's unread `ai_started` notices stands: `over` once a later entry of the record
 * left that state (the turn's end); `changed` when an entry of the turn changed a field or an `ai_changed` of it came;
 * `waitingOn` — who is to approve (ids, once each) the 承認のお願い about this record made since the start and still
 * pending, up to the turn's end: what the AI prepared but has not written (an unattended run's writes wait for a person). Over with nothing
 * changed and nothing waiting reads 「読みました。直す所はありませんでした」; something waiting says what waits and for whom.
 * Only notices whose turn is over or that have something waiting are listed. Reads each record's ledger once, through
 * `ledgerOf` (shared by one list).
 */
export interface AiTurnSoFar {
  over: boolean
  changed: boolean
  /** A value of the record was written (a field, not only its state or links) or an `ai_changed` of it came. */
  wrote: boolean
  waitingOn: string[]
}

export function aiTurnsOf(
  rows: readonly NotificationRow[], ledgerOf: (recordId: string) => LedgerEntry[], waitingOf: (recordId: string, since: string, until: string | null) => string[],
): Map<string, AiTurnSoFar> {
  const turns = new Map<string, AiTurnSoFar>()
  for (const r of rows) {
    if (r.kind !== 'ai_started' || r.readAt !== null) continue
    const ledger = ledgerOf(r.recordId)
    const start = ledger.find(e => e.version === r.recordVersion)
    if (!start || start.toState === null) continue
    const end = ledger.find(e => e.version > r.recordVersion && e.fromState === start.toState && e.toState !== start.toState)
    const last = end?.version ?? Infinity
    const waitingOn = waitingOf(r.recordId, start.at, end?.at ?? null)
    if (!end && waitingOn.length === 0) continue
    const turn = ledger.filter(e => e.version > r.recordVersion && e.version <= last)
    const fieldsChanged = turn.some(e => e.changes.some(c => c.field !== 'state'))
    const valuesChanged = turn.some(e => e.changes.some(c => c.field !== 'state' && !c.field.startsWith('links.')))
    const told = rows.some(c => c.kind === 'ai_changed' && c.recordId === r.recordId && c.recordVersion > r.recordVersion && c.recordVersion <= last)
    turns.set(r.id, { over: end !== undefined, changed: fieldsChanged || told, wrote: valuesChanged || told, waitingOn })
  }
  return turns
}

/**
 * An AI turn's line once something it prepared waits for a person (`aiTurnsOf`): nothing written yet says only that it
 * prepared; a turn that also changed something says both — never 「反映しました」 for what is not written.
 */
export function aiTurnWaitingText(title: string, turn: AiTurnSoFar, who: (userId: string) => string): string {
  const waiting = `${turn.waitingOn.map(who).join('・')}の確かめを待っています`
  return turn.wrote
    ? `AI が「${title}」に反映しました。ほかの変更は、${waiting}`
    : `AI が「${title}」の変更を準備しました。${waiting}`
}

/**
 * A value as the member reads it in a notice, as the approval card shows it (`approvals.ts` `shownValue`): a choice by its
 * label, money in yen (「1,500,000円」), a number with its commas, cut short.
 */
function shownValue(v: LedgerValue | undefined, field: Pick<FieldDef, 'optionLabels' | 'money'> | undefined): string {
  if (v === null || v === undefined || v === '') return '（なし）'
  const yen = field?.money ? parseYen(v) : null
  if (yen !== null) return yenText(yen)
  const s = typeof v === 'string' ? (field?.optionLabels?.[v] ?? v) : typeof v === 'number' ? v.toLocaleString('ja-JP') : String(v)
  return s.length > 40 ? `${s.slice(0, 40)}…` : s
}

/** How many AI changes not yet 確かめた the morning summary names by title (the rest are counted). */
export const AI_CHANGES_NAMED = 3

export function createNotificationService(deps: NotificationServiceDeps) {
  const { companyData, clock } = deps

  /**
   * `company_restored` as the bell shows it (also while records are off); a Mac notification while unread. Built when
   * read (deployment.md "After a restore"): what was stopped, what to check — the company's connectors by name —, how to resume.
   */
  function restoredItem(r: NotificationRow, companyId: string): NotificationItem {
    const read = r.readAt !== null
    return {
      id: r.id, kind: 'company_restored', recordId: '', recordType: '', recordTitle: '', version: 0, text: companyRestoredText(deps.connectorNamesOf?.(companyId) ?? []), createdAt: r.createdAt, read,
      ...(read ? {} : { desktop: { title: '会社のデータをバックアップから戻しました', body: '自動の仕事と AI を止めています。確かめてから元に戻してください' } }),
    }
  }

  /**
   * `push_refused` (push-check.md "Limits on receiving") as the inbox shows it, also while records are off: why the server
   * did not take a member's sync and what to do, the limits as they are now. Built when read from the key (reason) and
   * the actor (who pushed too much). A low disk is a Mac notification while unread.
   */
  function pushRefusedItem(r: NotificationRow, pusher: string): NotificationItem {
    const read = r.readAt !== null
    const limits = deps.pushLimits?.()
    const diskLow = pushRefusedReasonOf(r.dedupeKey) === 'disk_low'
    const text = diskLow
      ? `サーバーの空き容量が${limits ? `下限（${sizeText(limits.minFreeDiskBytes)}）` : '下限'}を下回ったため、メンバーの同期を受け取れていません。各自のPCには残っています。サーバーの管理者に、空き容量を増やすよう頼んでください`
      : `${pusher}の同期が、一度に送れる量の上限${limits ? `（${sizeText(limits.maxPushBytes)}）` : ''}を超えたため、サーバーで受け取れませんでした。本人のPCには残っています。大きなファイルを共有しないよう伝えるか、サーバーの管理者に上限を相談してください`
    return {
      id: r.id, kind: 'push_refused', recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read,
      ...(diskLow && !read ? { desktop: { title: 'サーバーの空き容量が足りません', body: 'メンバーの同期を受け取れていません' } } : {}),
    }
  }

  function kindsOf(handle: CompanyData, userId: string): Record<NotificationKind, boolean> {
    const kinds = { ...NOTIFICATION_DEFAULTS }
    const raw = handle.notifications.settings(userId)
    if (raw) {
      try {
        const saved = JSON.parse(raw) as Record<string, unknown>
        for (const k of NOTIFICATION_KINDS) if (typeof saved[k] === 'boolean') kinds[k] = saved[k] as boolean
      } catch { /* a broken row reads as the defaults */ }
    }
    return kinds
  }

  /** Read checks of several members in one company (each their own reader, built once). */
  function readersIn(companyId: string, handle: CompanyData) {
    const scopes = handle.scopes.listWithRules()
    const readers = new Map<string, ReturnType<typeof recordReader> | null>()
    return (userId: string, rec: RecordAccessRow): boolean => {
      if (!readers.has(userId)) {
        const role = deps.roleOf(companyId, userId)
        readers.set(userId, role === null ? null : recordReader({ companyId, userId, role }, scopes, deps.concerned))
      }
      return readers.get(userId)?.record(rec) ?? false
    }
  }

  /**
   * An absentee's item that reaches nobody — their delegate cannot read it
   * (「権限が足りない」) or is absent too (no chains) — told once to the
   * managers of the absentee's departments who can read it.
   */
  function stopRows(companyId: string, mayRead: (userId: string, rec: RecordAccessRow) => boolean, rec: RecordAccessRow, version: number, absenteeId: string, reason: StopReason): NotificationRow[] {
    const now = clock.now()
    return (deps.managersOf?.(companyId, absenteeId) ?? []).filter(m => mayRead(m, rec)).map(m => ({
      id: deps.ids.newId(), userId: m, kind: 'delegate_stopped', recordId: rec.id, recordVersion: version, action: '',
      actorId: null, actorKind: null, dedupeKey: `delegate_stopped:${rec.id}:${absenteeId}:${reason}`, createdAt: now, readAt: null, forUserId: absenteeId,
    }))
  }

  /**
   * The absentee's waiting items (their 「あなたの番」, read as them) that
   * their delegate cannot read now; with `tell`, the stop notices for them
   * (and for every item when the delegate is absent too).
   */
  function coverCheck(companyId: string, absenteeId: string, cover: AbsenceCover, tell: boolean, countFor: string = absenteeId): { cannotRead: number; written: number } {
    const handle = companyData.forCompany(companyId)
    if (!handle.records.settings().enabled) return { cannotRead: 0, written: 0 }
    const mayRead = readersIn(companyId, handle)
    const waiting = waitingFor(handle.records, [absenteeId], new Set(handle.plugins.oldConnectionRecordIds()), r => mayRead(absenteeId, r)).items
      .slice(0, MAX_COMPUTED_CANDIDATES)
    const versions = new Map(handle.records.states(waiting.map(w => w.row.id)).map(s => [s.recordId, s.version]))
    const blocked = cover.kind === 'stopped' ? waiting : waiting.filter(w => !mayRead(cover.delegateId, w.row))
    const cannotRead = blocked.filter(w => mayRead(countFor, w.row)).length
    if (!tell) return { cannotRead, written: 0 }
    const reason: StopReason = cover.kind === 'stopped' ? 'delegate-absent' : 'cannot-read'
    const rows = blocked.flatMap(w => stopRows(companyId, mayRead, w.row, versions.get(w.row.id) ?? 0, absenteeId, reason))
    return { cannotRead, written: writeComputed(companyId, handle, rows) }
  }

  /**
   * Overdue requests (A-2) and stuck AI turns (C-18) among `candidates`, as
   * notice rows for their requester — only a requester who can read the
   * record now (an owner-only record's requester is its owner, and a notice
   * goes to nobody else). One rule for the server clock's sweep and the
   * read-time safety net; the dedupe keys make the two meet once.
   */
  function dueRowsOf(companyId: string, handle: CompanyData, candidates: RecordAccessRow[], defs: Map<string, TypeDefinition>, requester: string | null): NotificationRow[] {
    if (candidates.length === 0) return []
    const nowMs = clock.nowMs()
    const now = clock.now()
    const timeZone = deps.timeZoneOf?.(companyId) ?? DEFAULT_COMPANY_TIME_ZONE
    const holidays = deps.holidaysOf?.(companyId) ?? []
    const morning = overdueMorning(nowMs, timeZone, holidays)
    const byId = new Map(candidates.map(r => [r.id, r]))
    const scopes = handle.scopes.listWithRules()
    const readers = new Map<string, ReturnType<typeof recordReader> | null>()
    const readerOf = (userId: string) => {
      if (!readers.has(userId)) {
        const role = deps.roleOf(companyId, userId)
        readers.set(userId, role === null ? null : recordReader({ companyId, userId, role }, scopes, deps.concerned))
      }
      return readers.get(userId) ?? null
    }
    const rows: NotificationRow[] = []
    for (const s of handle.records.states(candidates.map(r => r.id))) {
      const rec = byId.get(s.recordId)
      const def = rec ? defs.get(rec.type) : undefined
      if (!rec || !def || s.state === null || def.final.includes(s.state)) continue
      let fields: Record<string, LedgerValue> = {}
      try { fields = JSON.parse(s.fields) as Record<string, LedgerValue> } catch { continue }
      const requestedBy = str(fields.requested_by)
      const assignee = str(fields.assignee)
      if (requestedBy === null || (requester !== null && requestedBy !== requester)) continue
      // What the member asked of someone else: their own work is already on their own list.
      if (assignee === null || assignee === requestedBy) continue
      if (!readerOf(requestedBy)?.record(rec)) continue
      const base = { userId: requestedBy, recordId: s.recordId, recordVersion: s.version, action: '', actorId: null, actorKind: null, createdAt: now, readAt: null }
      const due = str(fields.due)
      if (due !== null && due.slice(0, 10) < morning) {
        rows.push({ ...base, id: deps.ids.newId(), kind: 'overdue', dedupeKey: `overdue:${s.recordId}:${due}` })
      }
      // Still not accepted a business day after it began to wait: told once per wait (the entry that began it).
      if (s.state === acceptanceOf(rec.type)?.state) {
        const ledger = handle.records.ledger(rec.id)
        const began = [...ledger].reverse().find(e => e.toState === s.state && e.fromState !== s.state)
        if (began && companyNow(nowMs, timeZone) >= acceptanceReminderAt(companyNow(Date.parse(began.at), timeZone), holidays)) {
          rows.push({ ...base, id: deps.ids.newId(), kind: 'acceptance_waiting', dedupeKey: `acceptance_waiting:${s.recordId}:${began.version}` })
        }
      }
      if (aiTurnStates(def).has(s.state) && nowMs - Date.parse(s.updatedAt) >= AI_TURN_STUCK_MS) {
        rows.push({ ...base, id: deps.ids.newId(), kind: 'ai_turn_stuck', dedupeKey: `ai_turn_stuck:${s.recordId}:${s.version}` })
      }
    }
    return rows
  }

  function requestTypes(handle: CompanyData): Map<string, TypeDefinition> {
    return new Map([...currentTypes(handle.records)].filter(([, t]) => implementsInterface(t.definition, 'work')).map(([n, t]) => [n, t.definition]))
  }

  /** Write computed rows (a dedupe key already there is skipped); signal the members who got a new one with its kind on. */
  /** The rows to write: never one of a feature turned off, nor one about a kind of record its recipient does not have shown. */
  const writtenRows = (companyId: string, rows: NotificationRow[]): NotificationRow[] => rows.filter(isWritten(companyId))
  function isWritten(companyId: string): (row: Pick<NotificationRow, 'userId' | 'kind' | 'recordId'>) => boolean {
    const hidden = deps.hiddenFrom?.(companyId)
    return r => !deps.noticeOff?.(companyId, r.kind, typeOfRecordId(r.recordId))
      && !(r.recordId !== '' && hidden?.(r.userId, r.kind, r.recordId))
  }

  /** `outsideLater`: the new rows are gathered there instead of being told outside now (a run that writes in pages tells once). */
  function writeComputed(companyId: string, handle: CompanyData, all: NotificationRow[], outsideLater?: NotificationRow[]): number {
    const rows = writtenRows(companyId, all)
    if (rows.length === 0) return 0
    const written = new Set(handle.notifications.insert(rows))
    const fresh = rows.filter(r => written.has(r.id))
    if (fresh.length === 0) return 0
    const told = [...new Set(fresh.filter(r => kindsOf(handle, r.userId)[r.kind as NotificationKind]).map(r => r.userId))]
    if (told.length > 0) { try { deps.push(companyId, told) } catch { /* their own check catches up */ } }
    if (outsideLater) outsideLater.push(...fresh)
    else tellOutside(companyId, handle, fresh)
    return fresh.length
  }

  function tellOutside(companyId: string, handle: CompanyData, fresh: NotificationRow[], oneRun = false): void {
    // The morning summary and 「明日が期限」 are the app's own reminders, not an outside message.
    // 「代わりの人に渡せない」 tells a manager of somebody else's turn: the app's bell only.
    // A passed wait is not the member's own turn: whoever turned the kind off gets no message outside either.
    const outside = fresh.filter(r => r.kind !== 'morning_summary' && r.kind !== 'due_tomorrow' && r.kind !== 'delegate_stopped' && (r.kind !== 'state_waiting' || kindsOf(handle, r.userId).state_waiting))
    if (outside.length === 0) return
    const readsNow = () => {
      const now = companyData.forCompany(companyId)
      const mayRead = readersIn(companyId, now)
      return (row: NotificationRow) => {
        const rec = now.records.byIds([row.recordId])[0]
        return rec !== undefined && mayRead(row.userId, rec)
      }
    }
    try { deps.outside?.(companyId, outside, { readsNow, oneRun }) } catch { /* never fails the notices */ }
  }

  const zoneOf = (companyId: string) => deps.timeZoneOf?.(companyId) ?? DEFAULT_COMPANY_TIME_ZONE
  const holidaysOf = (companyId: string) => deps.holidaysOf?.(companyId) ?? []

  /**
   * The member's 「あなたの番」 this week — the same items the title bar counts
   * (`records.myTurn`: their own and those of whom they cover, read with
   * their reader; only `turnTiming` `now`, shared/core/turn-timing.ts: a task
   * not started with no due or one after this week is not counted) — with how
   * many are due today and past due (company day).
   */
  function turnCounts(companyId: string, handle: CompanyData, userId: string, mayRead: (userId: string, rec: RecordAccessRow) => boolean, today: string, hidden = deps.hiddenFrom?.(companyId)) {
    const waiting = waitingFor(handle.records, [userId, ...(deps.actsFor?.(companyId, userId) ?? [])], new Set(handle.plugins.oldConnectionRecordIds()),
      r => mayRead(userId, r)).items
      // 「見るだけ」 records (their feature off) are out of 「あなたの番」, as in `records.myTurn`.
      // Nor what the member does not have shown: the counts are a notice too.
      .filter(w => mayRead(userId, w.row) && !deps.noticeOff?.(companyId, '', w.row.type) && !hidden?.(userId, 'morning_summary', w.row.id))
    const types = new Map(waiting.map(w => [w.row.id, w.row.type]))
    let total = 0
    let dueToday = 0
    let overdue = 0
    for (const s of handle.records.states(waiting.map(w => w.row.id))) {
      let fields: Record<string, LedgerValue> = {}
      try { fields = JSON.parse(s.fields) as Record<string, LedgerValue> } catch { continue }
      const r = { type: types.get(s.recordId) ?? '', state: s.state, fields }
      // A resting task given back by the clock waits for the member (read the ledger only then).
      const back = restingTask(r) && waitCameBack(r.type, handle.records.ledger(s.recordId)) !== null
      if (turnTiming({ ...r, waitCameBack: back }, today) !== 'now') continue
      total++
      const day = str(fields.due)?.slice(0, 10)
      if (day === today) dueToday++
      else if (day !== undefined && day < today) overdue++
    }
    return { total, dueToday, overdue }
  }

  /**
   * 「AI が変えた・まだ確かめていない」 (owner decision 2026-11-06): the member's `ai_changed` notices
   * since their last morning summary before `today` (all kept ones when there was none) that are
   * not 確かめた — the notice still unread (opening it, or 「すべて読んだ」, is 確かめた) and the
   * change not written back (by anyone) — about a record they can read now. Newest first.
   */
  function aiChangesToCheck(companyId: string, handle: CompanyData, userId: string, mayRead: (userId: string, rec: RecordAccessRow) => boolean, today: string) {
    const rows = handle.notifications.list(userId, ROWS_READ)
    const last = rows.find(r => r.kind === 'morning_summary' && (r.dedupeKey?.split(':')[1] ?? '') < today)
    const fresh = rows.filter(r => r.kind === 'ai_changed' && r.readAt === null && (!last || r.createdAt >= last.createdAt))
    const recs = new Map(handle.records.byIds([...new Set(fresh.map(r => r.recordId))]).map(r => [r.id, r]))
    const titles: string[] = []
    let total = 0
    for (const r of fresh) {
      const rec = recs.get(r.recordId)
      if (!rec || rec.removedAt !== null || !mayRead(userId, rec)) continue
      const op = handle.plugins.operation(r.dedupeKey?.slice('ai_changed:'.length) ?? '')
      if (op?.undoneBy) continue
      total++
      if (titles.length < AI_CHANGES_NAMED && !titles.includes(rec.title)) titles.push(rec.title)
    }
    return { total, titles }
  }

  /**
   * 「今日のあなたの番」: on a business day between MORNING_SUMMARY_FROM and
   * MORNING_SUMMARY_UNTIL (company time), one notice per member who has
   * something in 「あなたの番」 and is not absent today (`morning_summary:<day>`;
   * no record — the counts are built when read). Nothing on a day off.
   */
  function morningRows(companyId: string, handle: CompanyData, limit: number): NotificationRow[] {
    const now = companyNow(clock.nowMs(), zoneOf(companyId))
    const today = now.slice(0, 10)
    const time = now.slice(11, 16)
    if (!isBusinessDay(today, holidaysOf(companyId)) || time < MORNING_SUMMARY_FROM || time >= MORNING_SUMMARY_UNTIL) return []
    const key = `morning_summary:${today}`
    const hidden = deps.hiddenFrom?.(companyId)
    const done = new Set(handle.notifications.usersWithKey(key))
    const mayRead = readersIn(companyId, handle)
    const rows: NotificationRow[] = []
    for (const userId of (deps.membersOf?.(companyId) ?? []).filter(u => !done.has(u)).slice(0, limit)) {
      if (deps.coverOf?.(companyId, userId)) continue // absent today: their delegate has it
      if (turnCounts(companyId, handle, userId, mayRead, today, hidden).total === 0 && aiChangesToCheck(companyId, handle, userId, mayRead, today).total === 0) continue
      rows.push({
        id: deps.ids.newId(), userId, kind: 'morning_summary', recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: key, createdAt: clock.now(), readAt: null,
      })
    }
    return rows
  }

  /**
   * 「明日が期限」: from DUE_TOMORROW_FROM of the last business day before a
   * request's due day (`dueTomorrowDays`), to its assignee who can read it,
   * unless it is final (done, cancelled). Once per due value
   * (`due_tomorrow:<record>:<due>`): a due moved later is told again.
   */
  function dueTomorrowRows(companyId: string, handle: CompanyData, defs: Map<string, TypeDefinition>, limit: number): NotificationRow[] {
    const now = companyNow(clock.nowMs(), zoneOf(companyId))
    const days = dueTomorrowDays(now.slice(0, 10), holidaysOf(companyId))
    if (!days || now.slice(11, 16) < DUE_TOMORROW_FROM) return []
    const open = [...new Set([...defs.values()].flatMap(d => d.states.filter(st => !d.final.includes(st))))]
    const candidates = handle.records.candidates({ types: [...defs.keys()], states: open, ranges: [{ name: 'due', gte: days.from, lt: days.toExclusive }] }, limit)
    const byId = new Map(candidates.map(r => [r.id, r]))
    const mayRead = readersIn(companyId, handle)
    const rows: NotificationRow[] = []
    for (const st of handle.records.states(candidates.map(r => r.id))) {
      const rec = byId.get(st.recordId)
      const def = rec ? defs.get(rec.type) : undefined
      if (!rec || !def || st.state === null || def.final.includes(st.state)) continue
      let fields: Record<string, LedgerValue> = {}
      try { fields = JSON.parse(st.fields) as Record<string, LedgerValue> } catch { continue }
      const assignee = str(fields.assignee)
      const due = str(fields.due)
      if (assignee === null || due === null || !mayRead(assignee, rec)) continue
      rows.push({
        id: deps.ids.newId(), userId: assignee, kind: 'due_tomorrow', recordId: rec.id, recordVersion: st.version, action: '', actorId: null, actorKind: null,
        dedupeKey: `due_tomorrow:${rec.id}:${due}`, createdAt: clock.now(), readAt: null,
      })
    }
    return rows
  }

  /**
   * The waits of business types that have passed (services/type-waits.ts), to whom each names and only if they read the
   * record now and have its kind shown. What repeats is one notice a person a business day, and what had passed already
   * when the type began to have the wait one notice a person, each with how many (`action`), never one a record
   * (`waitTellings`). Told outside once, after every page.
   */
  function writeWaits(companyId: string, handle: CompanyData, limit: number): number {
    const mayRead = readersIn(companyId, handle)
    const shown = isWritten(companyId)
    const at = { nowMs: clock.nowMs(), timeZone: zoneOf(companyId), holidays: holidaysOf(companyId) }
    const row = (t: WaitTelling): NotificationRow =>
      ({ id: deps.ids.newId(), userId: t.userId, kind: 'state_waiting', recordId: t.recordId, recordVersion: t.enteredVersion, action: t.count > 1 ? String(t.count) : '', actorId: null, actorKind: null, dedupeKey: t.key, createdAt: clock.now(), readAt: null })
    const tellings = waitTellings(companyNow(at.nowMs, at.timeZone).slice(0, 10))
    const fresh: NotificationRow[] = []
    let written = 0
    try {
      for (const page of passedWaits(handle, currentTypes(handle.records), at, limit)) {
        const rows = page.flatMap(p => tellings.told(p, p.people.filter(u => mayRead(u, p.record) && shown({ userId: u, kind: 'state_waiting', recordId: p.record.id })))).map(row)
        // Past the limit the rest is the next run's; every page is still read, for the whole count of what is told as one.
        if (written < limit) written += writeComputed(companyId, handle, rows, fresh)
      }
      written += writeComputed(companyId, handle, tellings.together().map(row), fresh)
    } finally {
      tellOutside(companyId, handle, fresh)
    }
    return written
  }

  /**
   * A business type's records whose AI's turn did not move and that nobody else asked for (services/stuck-turns.ts): the
   * person whose AI it waits for, one notice a business morning, with how many (`action`). Where somebody else asked, they
   * are told instead (`dueRowsOf`).
   */
  function writeStuckTurns(companyId: string, handle: CompanyData): number {
    const [timeZone, holidays] = [zoneOf(companyId), holidaysOf(companyId)]
    const morning = overdueMorning(clock.nowMs(), timeZone, holidays)
    const before = overdueMorning(companyTimeMs(`${morning}T00:00`, timeZone), timeZone, holidays)
    const mayRead = readersIn(companyId, handle)
    const current = currentTypes(handle.records)
    const mine = new Map<string, StuckTurn[]>()
    for (const turn of stuckTurns(handle, current, { before, morning, timeZone, stuckMs: AI_TURN_STUCK_MS })) {
      const { record, requestedBy, assignee, holder } = turn
      const def = current.get(record.type)?.definition
      const asker = def && implementsInterface(def, 'work') && assignee !== null && requestedBy !== assignee ? requestedBy : null
      if ((asker !== null && mayRead(asker, record)) || !mayRead(holder, record)) continue
      const row: NotificationRow = { id: deps.ids.newId(), userId: holder, kind: 'ai_turn_stuck', recordId: record.id, recordVersion: turn.enteredVersion, action: '', actorId: null, actorKind: null, dedupeKey: null, createdAt: clock.now(), readAt: null }
      if (writtenRows(companyId, [row]).length > 0) mine.set(holder, [...(mine.get(holder) ?? []), turn])
    }
    return writeComputed(companyId, handle, [...mine].map(([userId, turns]) => ({
      id: deps.ids.newId(), userId, kind: 'ai_turn_stuck', recordId: turns[0].record.id, recordVersion: turns[0].enteredVersion, action: String(turns.length),
      actorId: null, actorKind: null, dedupeKey: `${STUCK_MORNING}${morning}`, createdAt: clock.now(), readAt: null,
    })))
  }

  /** The read-time safety net: what the member asked for, by the clock's rule (no duplicates: same keys). */
  function computeDue(member: Member, handle: CompanyData, reader: ReturnType<typeof recordReader>) {
    const defs = requestTypes(handle)
    if (defs.size === 0) return
    const candidates = handle.records.candidates({ types: [...defs.keys()], fields: [{ name: 'requested_by', values: [member.userId] }] }, MAX_COMPUTED_CANDIDATES)
      .filter(r => reader.record(r))
    writeComputed(member.companyId, handle, dueRowsOf(member.companyId, handle, candidates, defs, member.userId))
  }

  const personText = (id: string | null | undefined, names: Map<string, { email: string; name: string | null }>) => {
    const a = id ? names.get(id) : undefined
    return a ? `${a.name || a.email}さん` : 'だれか'
  }

  function actorText(row: NotificationRow, names: Map<string, { email: string; name: string | null }>): string {
    if (row.actorKind === 'external') return row.actorId === CLOCK_ACTOR.id ? 'ACB' : 'つないでいるサービス'
    const a = row.actorId ? names.get(row.actorId) : undefined
    const who = a ? `${a.name || a.email}さん` : 'だれか'
    return row.actorKind === 'ai' ? `${who}の AI` : who
  }

  function textOf(row: NotificationRow, rec: RecordRow, def: TypeDefinition | undefined, handle: CompanyData, names: Map<string, { email: string; name: string | null }>): string {
    const t = `「${rec.title}」`
    // The member's own AI is 「AI」 (their name in their own notice says nothing).
    const actor = row.kind === 'ai_changed' && row.actorKind === 'ai' && row.actorId === row.userId ? 'AI ' : actorText(row, names)
    const entry = () => handle.records.ledger(rec.id).find(e => e.version === row.recordVersion)
    if (row.kind === 'delegate_stopped') {
      const who = personText(row.forUserId, names)
      return row.dedupeKey?.endsWith(':delegate-absent')
        ? `${who}も代わりの人も不在のため、${t}を受け持つ人がいません`
        : `${who}の不在中、代わりの人が${t}を見られないため止まっています（権限が足りない）`
    }
    const text = row.kind === 'asked' ? askedText(row, t, personText(row.actorId, names), def, entry) : textFor(row, t, actor, def, entry)
    return row.forUserId ? `（${personText(row.forUserId, names)}の代わり）${text}` : text
  }

  /** 「Aliceさんから「見積書」を頼まれました」 (+ the AI prepared it first; + 引き受け待ち asks to decide). */
  function askedText(row: NotificationRow, t: string, asker: string, def: TypeDefinition | undefined, entry: () => LedgerEntry | undefined): string {
    const since = Number(row.dedupeKey?.split(':').at(-1))
    const prepared = since !== row.recordVersion ? '（AI が用意しました）' : ''
    const awaiting = def !== undefined && entry()?.toState === acceptanceOf(def.name)?.state ? '。引き受けるか、受けられないかを決めてください' : ''
    return `${asker}から${t}を頼まれました${prepared}${awaiting}`
  }

  /** 「明日が期限」's due (from its dedupe key) and the words for it, relative to `today`. */
  function dueTomorrowWords(row: NotificationRow, today: string): { due: string; when: string } {
    const due = row.dedupeKey?.split(':').slice(2).join(':') ?? ''
    return { due, when: due.slice(0, 10) === addDays(today, 1) ? '明日' : dueText(due.slice(0, 10)) }
  }

  /**
   * The morning summary's words: 「今日のあなたの番 5件（期限が今日 2件・期限を過ぎた 1件）」, then — while
   * there are any — 「AI が変えた・まだ確かめていない 2件：「A社」「B社」」.
   */
  function morningText(c: { total: number; dueToday: number; overdue: number }, ai: { total: number; titles: string[] } = { total: 0, titles: [] }): string {
    const parts = [...(c.dueToday > 0 ? [`期限が今日 ${c.dueToday}件`] : []), ...(c.overdue > 0 ? [`期限を過ぎた ${c.overdue}件`] : [])]
    const turn = c.total === 0 ? '今日のあなたの番は、いまはありません' : `今日のあなたの番 ${c.total}件${parts.length > 0 ? `（${parts.join('・')}）` : ''}`
    if (ai.total === 0) return turn
    const named = ai.titles.map(t => `「${t}」`).join('')
    const more = ai.total > ai.titles.length ? `ほか` : ''
    return `${turn}。AI が変えた・まだ確かめていない ${ai.total}件：${named}${more}`
  }

  function textFor(row: NotificationRow, t: string, actor: string, def: TypeDefinition | undefined, entry: () => LedgerEntry | undefined): string {
    switch (row.kind as NotificationKind) {
      case 'approval_result': {
        const to = entry()?.toState
        if (to === 'approved') return `${t}が承認されました（${actor}）`
        if (to === 'sent_back') return `${t}が差し戻されました（${actor}）`
        if (to === 'withdrawn') return `${t}は取り下げられました`
        if (to === 'stale') return `${t}は中身が変わったため、使えなくなりました`
        if (to === 'failed') return `${t}は承認されましたが、実行できませんでした`
        return `${t}の状態が変わりました`
      }
      case 'request_accepted':
        return entry()?.action === 'accept' ? `${actor}が${t}を引き受けました` : `${t}は担当の人が受け持つことになりました（${actor}）`
      case 'acceptance_waiting':
        return `${t}は、頼んでから 1 営業日たってもまだ引き受けられていません。担当の人に声をかけるか、ほかの人に頼んでください`
      case 'ok_completed':
        return `${actor}が${t}を、あなたの OK で完了にしました`
      case 'request_done': {
        const label = def?.actions[row.action]?.label
        const past = label ? pastTense(label) : null
        return past ? `${actor}が${t}を${past}` : `${t}が終わりました（${actor}）`
      }
      case 'request_returned': {
        const label = def?.actions[row.action]?.label
        return `${actor}が${t}をあなたに戻しました${label ? `（${label}）` : ''}`
      }
      case 'due_changed': {
        const after = entry()?.changes.find(c => c.field === 'due')?.after
        return typeof after === 'string' ? `${actor}が${t}の期限を${dueText(after)}に変えました` : `${actor}が${t}の期限をなくしました`
      }
      case 'overdue': {
        const due = row.dedupeKey?.split(':').slice(2).join(':') ?? ''
        return `${t}が期限（${dueText(due)}）を過ぎています`
      }
      case 'reply_arrived':
        return `${t}に相手から返事が来ました。AI が終わりの条件と照らし合わせます`
      case 'from_message':
        return `来た連絡から、やることを作りました：${t}`
      case 'nudged':
        return `${actor}から${t}の催促が届きました`
      case 'minutes_arrived':
        return `議事録が届きました：${t}`
      case 'ai_started': {
        const label = def?.actions[row.action]?.label
        return label ? `AI が${t}の「${label}」を始めました` : `AI が${t}の仕事を始めました`
      }
      case 'ai_changed': {
        const e = entry()
        const what = (e?.changes ?? []).filter(c => c.field !== 'state').map(c => {
          const f = def?.fields[c.field]
          return `${f?.label ?? c.field} ${shownValue(c.before, f)} → ${shownValue(c.after, f)}`
        })
        const note = (e?.note ?? '').trim()
        const why = note ? `。理由：${note.length > 120 ? `${note.slice(0, 120)}…` : note}` : ''
        return what.length > 0
          ? `${actor}が${t}を自動で変えました：${what.join('、')}${why}`
          : `${actor}が${t}について、つないでいるサービスに自動で記録しました${why}`
      }
      case 'replied_done':
        return `返事をしたので完了にしました：${t}`
      case 'mail_left_inbox':
        return `${entry()?.note || 'メールでアーカイブ済み'}のため、閉じました：${t}`
      case 'mail_archived':
        return `${entry()?.note || 'メールでもアーカイブしました'}：${t}`
      case 'calendar_added':
        return `${entry()?.note || 'カレンダーに予定を入れました'}：${t}`
      case 'calendar_not_added':
        return `${entry()?.note || '予定が重なっていたので、カレンダーには入れませんでした'}：${t}`
      case 'intake_unsure':
        return `${t}は誰が受け持つか決めきれませんでした。自分の担当にするか、やることにしないかを決めてください`
      case 'after_meeting_not_started':
        return `${t}のあとの準備が、まだ始まっていません。会議を開いて［もう一度］を押してください`
      case 'ai_turn_stuck':
        if (row.dedupeKey?.startsWith(STUCK_MORNING)) return `朝の時点で、${t}${Number(row.action) > 1 ? `など ${row.action} 件` : ''}の AI の番が 24 時間以上進んでいませんでした。開いて確かめてください`
        return `${t}の AI の番が 24 時間以上進んでいません。担当の人のアプリが閉じているかもしれません`
      case 'wait_over': {
        const to = entry()?.toState
        const ai = to !== undefined && to !== null && def !== undefined && aiTurnStates(def).has(to)
        return `${t}の返事・届く見込みの日時が過ぎました。${ai ? 'AI が追いかけを用意します' : '追いかけてください'}`
      }
      default: {
        // Asked and waiting for the member's 「引き受ける」.
        if ((row.action === 'create' || row.action === 'assign') && entry()?.toState === acceptanceOf(def?.name ?? '')?.state) {
          return `${actor}から${t}を頼まれました。引き受けるか、受けられないかを決めてください`
        }
        if (row.action === 'create') return `${actor}が${t}であなたを担当にしました`
        if (row.action === 'undo') return `${actor}が${t}の変更を取り消しました`
        const label = def?.actions[row.action]?.label
        // 用意ができた: already a sentence about the record.
        if (label?.endsWith('た')) return `${t}の${label}（${actor}）`
        const past = label ? pastTense(label) : null
        return past ? `${actor}が${t}で${past}` : `${t}が動きました（${actor}）`
      }
    }
  }

  const marks = createNoticeMarks({ companyData, clock, timeZoneOf: zoneOf, holidaysOf, workTypes: requestTypes })

  return {
    /** What waits for a member and has no due of its own, marked: may it wait for the next gathering (notice-marks.ts)? */
    markTurn: marks.markTurn,
    markSets: marks.markSets,

    /**
     * The engine told these members about this entry (composition.ts): one
     * notice each (never the actor), then a content-free push to those who
     * have that kind on. Never throws into the engine.
     */
    recordChange(companyId: string, userIds: string[], change: RecordChange): void {
      const handle = companyData.forCompany(companyId)
      const def = currentTypes(handle.records).get(change.type)?.definition
      const final = new Set(def?.final ?? [])
      const now = clock.now()
      let rows: NotificationRow[] = []
      // Only members who can read the record now get a notice (and a signal): an owner-only
      // record's notice reaches its owner alone, admins included (records.md "Owner-only").
      const rec = handle.records.byIds([change.entry.recordId])[0]
      const scopes = handle.scopes.listWithRules()
      const mayRead = (userId: string) => {
        const role = deps.roleOf(companyId, userId)
        return rec !== undefined && role !== null && recordReader({ companyId, userId, role }, scopes, deps.concerned).record(rec)
      }
      const recipients = new Set(userIds)
      const stops: NotificationRow[] = []
      const readerOf = readersIn(companyId, handle)
      let ledger: LedgerEntry[] | null = null
      const ledgerOf = () => (ledger ??= handle.records.ledger(change.entry.recordId))
      /** The messages the record names under these origin links (records of the message type only). */
      const originIdsOf = (names: string[]) => {
        const ids = handle.records.linksFrom([change.entry.recordId]).filter(l => names.includes(l.name) && l.targetId !== null).map(l => l.targetId as string)
        return handle.records.byIds(ids).filter(r => r.type === MESSAGE_TYPE).map(r => r.id)
      }
      for (const userId of recipients) {
        if (!mayRead(userId)) continue
        const asked = askedOf(userId, change, def, ledgerOf)
        const fromMessage = !asked && fromMessageOf(userId, change, def, ledgerOf, originIdsOf)
        // Their own AI completed what their reply finished (the inbox's reply check, owner FB #19).
        const repliedDone = !asked && !fromMessage && repliedDoneOf(userId, change, final)
        // An AI changed their record automatically (owner decision 2026-11-06): told with ［元に戻す］.
        const aiChanged = !asked && !fromMessage && !repliedDone ? aiChangedOf(userId, change) : null
        // An AI started its own turn on their record (「AI が読み始めました」): what it changes follows on the same row.
        const aiStarted = !asked && !fromMessage && !repliedDone && !aiChanged && aiStartedOf(userId, change, def)
        // Never the actor — except their own AI handing them what someone else asked, what it
        // made them from a message that came in, what it changed automatically or started on (they did not do that).
        if (userId === change.entry.actorId && !((asked || fromMessage || repliedDone || aiChanged || aiStarted) && change.entry.actorKind === 'ai')) continue
        // A meeting's minutes arrived (minutes.md): once per meeting and member, whoever's calendar found it.
        const arrived = !asked && !fromMessage && !repliedDone && !aiChanged && !aiStarted && minutesArrivedOf(change)
        const kind = asked ? 'asked' : fromMessage ? 'from_message' : repliedDone ? 'replied_done' : aiChanged ? 'ai_changed' : aiStarted ? 'ai_started' : arrived ? 'minutes_arrived' : noticeKind(userId, change, final)
        const base = aiChanged
          ? {
            recordId: change.entry.recordId, recordVersion: change.entry.version, action: change.entry.action, actorId: change.entry.actorId,
            actorKind: change.entry.actorKind, dedupeKey: `ai_changed:${aiChanged}`, createdAt: now, readAt: null,
          }
          : aiStarted
          ? {
            recordId: change.entry.recordId, recordVersion: change.entry.version, action: change.entry.action, actorId: change.entry.actorId,
            actorKind: change.entry.actorKind, dedupeKey: `ai_started:${change.entry.recordId}:${change.entry.version}`, createdAt: now, readAt: null,
          }
          : arrived
          ? {
            recordId: change.entry.recordId, recordVersion: change.entry.version, action: change.entry.action, actorId: change.entry.actorId,
            actorKind: change.entry.actorKind, dedupeKey: `minutes_arrived:${change.entry.recordId}`, createdAt: now, readAt: null,
          }
          : fromMessage
          ? {
            recordId: change.entry.recordId, recordVersion: change.entry.version, action: change.entry.action, actorId: change.entry.actorId,
            actorKind: change.entry.actorKind, dedupeKey: `from_message:${change.entry.recordId}`, createdAt: now, readAt: null,
          }
          : asked
          ? {
            // Once per assignment; the asker stands as the actor (「〇〇さんから頼まれました」).
            recordId: change.entry.recordId, recordVersion: change.entry.version, action: change.entry.action, actorId: asked.asker,
            actorKind: 'human' as const, dedupeKey: `asked:${change.entry.recordId}:${asked.since}`, createdAt: now, readAt: null,
          }
          : {
            recordId: change.entry.recordId, recordVersion: change.entry.version, action: change.entry.action, actorId: change.entry.actorId,
            actorKind: change.entry.actorKind, dedupeKey: null, createdAt: now, readAt: null,
          }
        rows.push({ id: deps.ids.newId(), userId, kind, ...base })
        // An absentee's notice also goes to their delegate (their own read check), or the stop to the managers.
        const cover = deps.coverOf?.(companyId, userId) ?? null
        if (!cover || rec === undefined) continue
        if (cover.kind === 'delegate' && mayRead(cover.delegateId)) {
          // Her own calendar's time is hers alone (inbox.md "A meeting time settled by her reply"): never passed on.
          if (kind !== 'calendar_added' && kind !== 'calendar_not_added' && cover.delegateId !== change.entry.actorId && !recipients.has(cover.delegateId)) {
            rows.push({ id: deps.ids.newId(), userId: cover.delegateId, kind, ...base, forUserId: userId })
          }
        } else if (change.fields.next_actor === userId || (change.fields.next_actor == null && change.fields.assignee === userId)) {
          // Only an item that now waits for the absentee is stuck.
          stops.push(...stopRows(companyId, readerOf, rec, change.entry.version, userId, cover.kind === 'stopped' ? 'delegate-absent' : 'cannot-read'))
        }
      }
      if (stops.length > 0) writeComputed(companyId, handle, stops, change.together?.rows)
      rows = writtenRows(companyId, rows)
      if (rows.length === 0) return
      // An `asked` already told for this assignment, or a `from_message` for this record, is skipped (its dedupe key).
      const written = new Set(handle.notifications.insert(rows))
      const fresh = rows.filter(r => written.has(r.id))
      if (fresh.length === 0) return
      const told = [...new Set(fresh.filter(r => kindsOf(handle, r.userId)[r.kind as NotificationKind]).map(r => r.userId))]
      if (told.length > 0) deps.push(companyId, told)
      if (change.together) { change.together.rows.push(...fresh); return }
      try { deps.outside?.(companyId, fresh) } catch { /* never fails the engine's write */ }
    },

    /**
     * A run that brings in many records (an import): each is in the bell at once, and what is told outside ACB is told
     * together, once, when the run ends — done, stopped or failed. The run hands `together` on with each change it
     * writes; it cannot forget to tell. A server stopped mid-run tells none of it outside: the bell has it.
     */
    async tellTogether<T>(companyId: string, run: (together: NoticesTogether) => Promise<T>): Promise<T> {
      const together: NoticesTogether = { rows: [] }
      try { return await run(together) } finally {
        tellOutside(companyId, companyData.forCompany(companyId), together.rows, true)
      }
    },

    /**
     * The server clock's job (services/server-clock.ts): overdue and stuck-AI-turn
     * notices of one company, at most `limit` records looked at per kind (so one
     * company's backlog cannot hold up the others). Newest dues first: a due that
     * just had its morning is always within the limit. Returns the notices written.
     */
    sweep(companyId: string, limit: number): number {
      const handle = companyData.forCompany(companyId)
      if (!handle.records.settings().enabled) return 0
      // Any business type may declare a wait, `work` or not.
      let waits = 0
      try { waits = writeWaits(companyId, handle, limit) } catch (err) {
        // The company's other notices never wait for these.
        logError('notifications', 'waits of business types failed', err, { company: logId(companyId) })
      }
      try { waits += writeStuckTurns(companyId, handle) } catch (err) {
        logError('notifications', 'stuck AI turns of business types failed', err, { company: logId(companyId) })
      }
      const defs = requestTypes(handle)
      if (defs.size === 0) return waits
      const types = [...defs.keys()]
      const morning = overdueMorning(clock.nowMs(), deps.timeZoneOf?.(companyId) ?? DEFAULT_COMPANY_TIME_ZONE, deps.holidaysOf?.(companyId) ?? [])
      const open = [...new Set([...defs.values()].flatMap(d => d.states.filter(s => !d.final.includes(s))))]
      const overdue = handle.records.candidates({ types, states: open, ranges: [{ name: 'due', lt: morning }], sort: { field: 'due', order: 'desc' } }, limit)
      const aiTurn = [...new Set([...defs.values()].flatMap(d => [...aiTurnStates(d)]))]
      const stuck = aiTurn.length > 0 ? handle.records.candidates({ types, states: aiTurn }, limit) : []
      const awaiting = [...new Set(types.map(t => acceptanceOf(t)?.state).filter((x): x is string => x !== undefined))]
      const unaccepted = awaiting.length > 0 ? handle.records.candidates({ types: types.filter(t => acceptanceOf(t)), states: awaiting }, limit) : []
      const seen = new Map([...overdue, ...stuck, ...unaccepted].map(r => [r.id, r]))
      let written = waits + writeComputed(companyId, handle, dueRowsOf(companyId, handle, [...seen.values()], defs, null))
      written += writeComputed(companyId, handle, dueTomorrowRows(companyId, handle, defs, limit))
      written += writeComputed(companyId, handle, morningRows(companyId, handle, limit))
      // Absences that began (or whose delegate became absent): what waits for the absentee and reaches nobody.
      for (const a of (deps.activeAbsences?.(companyId) ?? []).slice(0, limit)) {
        const cover = deps.coverOf?.(companyId, a.userId)
        if (cover) written += coverCheck(companyId, a.userId, cover, true).written
      }
      return written
    },

    /** The clock's: what follows these meetings has not begun (`startLate` says whom to tell). Once each; the number written. */
    tellNotStarted(companyId: string, late: ReadonlyArray<{ userId: string; meetingId: string; version: number }>): number {
      return writeComputed(companyId, companyData.forCompany(companyId), late.map(l => ({
        id: deps.ids.newId(), userId: l.userId, kind: 'after_meeting_not_started', recordId: l.meetingId, recordVersion: l.version, action: '', actorId: null, actorKind: null,
        dedupeKey: `after_meeting_not_started:${l.meetingId}:${l.version}`, createdAt: clock.now(), readAt: null,
      })))
    },

    /** A plugin's step did not start, or stopped, on what arrived from outside: each `key` (step and day) once per member. */
    tellStepNotStarted(companyId: string, told: ReadonlyArray<{ userId: string; key: string }>): number {
      return writeComputed(companyId, companyData.forCompany(companyId), told.map(t => ({
        id: deps.ids.newId(), userId: t.userId, kind: 'step_not_started', recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: t.key, createdAt: clock.now(), readAt: null,
      })))
    },

    /**
     * After an absence was set (services/absences.ts): how many of the
     * absentee's waiting items the delegate cannot read now; when the absence
     * has begun, the managers are told at once (else the clock tells them
     * when it begins).
     */
    delegateCannotRead(companyId: string, absenteeId: string, delegateId: string, setterId: string): number {
      const cover = deps.coverOf?.(companyId, absenteeId) ?? null
      const active = cover !== null && cover.delegateId === delegateId
      return coverCheck(companyId, absenteeId, active ? cover : { kind: 'delegate', delegateId }, active, setterId).cannotRead
    },

    /** `GET /me/notifications`: the member's notices they may see now, newest first. */
    list(member: Member): Outcome<NotificationList> {
      const handle = companyData.forCompany(member.companyId)
      deps.browserAccessNoticesFor?.(member)
      // A 「サイトを使えるようにする」 request's notice: which request, or null (another notice, or not this member's to see).
      const accessOf = (r: NotificationRow) => (r.kind === 'browser_shape_changed' ? deps.browserAccessNoticeOf?.(member, r.dedupeKey) ?? null : null)
      const shapeItem = (r: NotificationRow): NotificationItem => {
        const access = accessOf(r)
        return { id: r.id, kind: 'browser_shape_changed', recordId: '', recordType: '', recordTitle: '', version: 0, text: deps.browserShapeNoticeOf?.(member, r.dedupeKey) as string, createdAt: r.createdAt, read: r.readAt !== null,
          ...(access ? { browserAccess: { requestId: access.requestId, state: access.state, words: access.words } } : {}) }
      }
      // An AI's question while it is the member's turn, else null: asked once per row.
      const questionTexts = new Map<string, { questionId: string; text: string } | null>()
      const questionNotice = (r: NotificationRow) => {
        if (!questionTexts.has(r.id)) questionTexts.set(r.id, r.kind === 'run_question' ? deps.runQuestionNoticeOf?.(member, r.dedupeKey) ?? null : null)
        return questionTexts.get(r.id) ?? null
      }
      // A request or a question still waiting for this member: neither newer notices nor its age ever take it off the list.
      const waits = (r: NotificationRow) => accessOf(r)?.state === 'pending' || questionNotice(r) !== null
      const listed = (rows: NotificationRow[]) => rows.filter((r, i) => i < NOTIFICATION_LIST_MAX || waits(r))
      // The member's rows, the ones past their days forgotten: a push refused every day while records are off must not pile up.
      const kept = (): NotificationRow[] => {
        const before = new Date(clock.nowMs() - NOTIFICATION_KEEP_DAYS * 86_400_000).toISOString()
        const rows = handle.notifications.list(member.userId, ROWS_READ).filter(r => r.createdAt >= before || waits(r))
        handle.notifications.prune(member.userId, before, rows.filter(r => r.createdAt < before).map(r => r.id))
        return rows
      }
      // Records off: only the company's own notices (a restore: deployment.md "After a restore") and a request for a site
      // (「ブラウザ操作」 works without records), never a record's.
      if (!handle.records.settings().enabled) {
        const kinds = kindsOf(handle, member.userId)
        const rows = kept()
          .filter(r => isNotificationKind(r.kind) && kinds[r.kind] && r.recordId === ''
            && (accessOf(r) !== null || ((r.kind === 'company_restored' || r.kind === 'push_refused') && hasFullAccess(member.role))))
        const shown = listed(rows)
        const names = deps.accounts.byIds([...new Set(shown.flatMap(r => (r.kind === 'push_refused' && r.actorId ? [r.actorId] : [])))])
        const items = shown.map(r => (r.kind === 'browser_shape_changed' ? shapeItem(r) : r.kind === 'push_refused' ? pushRefusedItem(r, personText(r.actorId, names)) : restoredItem(r, member.companyId)))
        return ok({ available: false, unread: rows.filter(r => r.readAt === null).length, items })
      }
      const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
      computeDue(member, handle, reader)
      const kinds = kindsOf(handle, member.userId)
      const rows = kept().filter(r => isNotificationKind(r.kind) && kinds[r.kind])
      const recordless = new Set<string>(RECORDLESS_NOTIFICATION_KINDS)
      const recs = new Map(handle.records.byIds([...new Set(rows.filter(r => r.recordId !== '').map(r => r.recordId))]).map(r => [r.id, r]))
      // Read access is checked now: a record the member can no longer read shows nothing.
      // A paused job's notice: `job_paused:<job id>:<reason>:<at>`, shown only while the member may see the job.
      const jobNotice = (r: NotificationRow) => {
        const [, jobId = '', reason = ''] = (r.dedupeKey ?? '').split(':')
        const job = deps.jobNoticeOf?.(member, jobId) ?? null
        return job ? { name: job.name, reason, state: job.state ?? null } : null
      }
      // An occurrence's notice: `<kind>:<job id>:<occurrence id>`, shown only while the member may see the job.
      const occurrenceNotice = (r: NotificationRow) => {
        const [, jobId = '', occurrenceId = ''] = (r.dedupeKey ?? '').split(':')
        return deps.jobOccurrenceNoticeOf?.(member, jobId, occurrenceId) ?? null
      }
      // 「受け取りが要ります」: `job_accept_needed:<job id>:<version>`, shown only while it still waits for the member.
      const acceptNotice = (r: NotificationRow) => {
        const [, jobId = '', version = ''] = (r.dedupeKey ?? '').split(':')
        return /^[1-9][0-9]{0,8}$/.test(version) ? deps.jobAcceptNoticeOf?.(member, jobId, Number(version)) ?? null : null
      }
      // A member's proposal: `job_proposal:<proposal id>`, shown only while it waits and the reader is an owner / admin.
      const proposalNotice = (r: NotificationRow) => deps.jobProposalNoticeOf?.(member, (r.dedupeKey ?? '').split(':')[1] ?? '') ?? null
      // Its return, to the proposer: `job_proposal_returned:<proposal id>`.
      const returnedNotice = (r: NotificationRow) => deps.jobProposalReturnedOf?.(member, (r.dedupeKey ?? '').split(':')[1] ?? '') ?? null
      const shapeNotice = (r: NotificationRow) => deps.browserShapeNoticeOf?.(member, r.dedupeKey) ?? null
      const pcReadyNotice = (r: NotificationRow) => deps.browserPcReadyNoticeOf?.(member, r.dedupeKey) ?? null
      const loginWaitNotice = (r: NotificationRow) => deps.browserLoginWaitNoticeOf?.(member, r.dedupeKey) ?? null
      const keyRefusedNotice = (r: NotificationRow) => deps.keyRefusedNoticeOf?.(member, r.dedupeKey) ?? null
      const reminderNotice = (r: NotificationRow) => deps.reminderNoticeOf?.(member, r.dedupeKey) ?? null
      const watchNotice = (r: NotificationRow) => deps.watchNoticeOf?.(member, r.dedupeKey) ?? null
      // 「OK を省く」: asked once per row (the filter and the words read the same answer).
      const waiverTexts = new Map<string, string | null>()
      const waiverNotice = (r: NotificationRow) => {
        if (!waiverTexts.has(r.id)) waiverTexts.set(r.id, deps.okWaiverNoticeOf?.(member, r.dedupeKey) ?? null)
        return waiverTexts.get(r.id) ?? null
      }
      const jobOccurrenceKinds = new Set<string>(JOB_OCCURRENCE_NOTIFICATION_KINDS)
      // An event job's stopped chain: `job_chain_stopped:<job id>:<at>` (the time has `:` in it: the rest of the key).
      const chainStopped = (r: NotificationRow) => {
        const [, jobId = '', ...rest] = (r.dedupeKey ?? '').split(':')
        return deps.jobChainStoppedOf?.(member, jobId, rest.join(':')) ?? null
      }
      // The day a stop began (its key's time), in company time — null when the key does not say.
      const stopDay = (r: NotificationRow): string | null => {
        const at = Date.parse((r.dedupeKey ?? '').split(':').slice(2).join(':'))
        return Number.isNaN(at) ? null : dueText(companyNow(at, zoneOf(member.companyId)).slice(0, 10))
      }
      // A set watch past its day's limit: `job_day_limit:<job id>:<day>`, shown only to its responsible person.
      const dayLimit = (r: NotificationRow) => deps.jobDayLimitOf?.(member, (r.dedupeKey ?? '').split(':')[1] ?? '') ?? null
      // A set watch's 見送る: `job_set_declined:<job id>:<occurrence id>`, shown only while its meeting is the reader's to read.
      // Asked once per row (the filter and the words read the same answer).
      const declined = new Map<string, { meeting: string; reason: string } | null>()
      const setDeclined = (r: NotificationRow) => {
        if (!declined.has(r.id)) {
          const [, jobId = '', occurrenceId = ''] = (r.dedupeKey ?? '').split(':')
          declined.set(r.id, deps.jobSetDeclinedOf?.(member, jobId, occurrenceId) ?? null)
        }
        return declined.get(r.id) ?? null
      }
      // 「AI が…を始めました」 whose turn is over with nothing changed (no `ai_changed` of it for this member since): read
      // as 「読みました。直す所はありませんでした」 and looked at — built when read, nothing stored, not counted as unread.
      // One list reads a record's ledger and a plugin's outside name once, however many notices name them.
      const ledgers = new Map<string, LedgerEntry[]>()
      const ledgerOf = (recordId: string) => { let l = ledgers.get(recordId); if (!l) { l = handle.records.ledger(recordId); ledgers.set(recordId, l) } return l }
      const places = new Map<string, string | null>()
      const placeOf = (pluginId: string) => { if (!places.has(pluginId)) places.set(pluginId, deps.outsideLabelOf?.(member.companyId, pluginId) ?? null); return places.get(pluginId) ?? null }
      // The one check of what this member may read in this list: the visible notices' records and the 承認のお願い named.
      const readable = (rec: RecordRow) => reader.record(rec)
      // The 承認のお願い about a record made between `since` and `until` (the turn's end, if over) and still pending, that
      // this member may read: their approvers.
      const waitingOf = (recordId: string, since: string, until: string | null): string[] => {
        const ids = handle.records.linksTo([recordId]).filter(l => l.name === 'bundle').map(l => l.sourceId)
        if (ids.length === 0) return []
        const pending = new Map(handle.records.states(ids).filter(st => st.state === 'pending').map(st => [st.recordId, st]))
        const out: string[] = []
        for (const a of handle.records.byIds([...pending.keys()])) {
          if (a.type !== 'approval' || a.removedAt !== null || a.createdAt < since || (until !== null && a.createdAt > until) || !readable(a)) continue
          let approver: string | null
          try { approver = str((JSON.parse(pending.get(a.id)!.fields) as Record<string, LedgerValue>).assignee) } catch { approver = null }
          if (approver && !out.includes(approver)) out.push(approver)
        }
        return out
      }
      const turns = aiTurnsOf(rows, ledgerOf, waitingOf)
      const turnNothing = (id: string) => { const t = turns.get(id); return t !== undefined && t.over && !t.changed && t.waitingOn.length === 0 }
      // Settled only once nothing it prepared still waits for a person.
      const turnOverAndDone = (id: string) => { const t = turns.get(id); return t !== undefined && t.over && t.waitingOn.length === 0 }
      const sheetReads = new Map<string, boolean>()
      const visible = rows.filter(r => {
        if (r.kind === 'job_set_declined') return r.recordId === '' && setDeclined(r) !== null
        if (r.kind === 'job_chain_stopped') return r.recordId === '' && chainStopped(r) !== null
        if (r.kind === 'job_day_limit') return r.recordId === '' && dayLimit(r) !== null
        if (r.kind === 'job_paused') return r.recordId === '' && jobNotice(r) !== null
        if (r.kind === 'job_accept_needed') return r.recordId === '' && acceptNotice(r) !== null
        if (r.kind === 'job_proposal') return r.recordId === '' && proposalNotice(r) !== null
        if (r.kind === 'job_proposal_returned') return r.recordId === '' && returnedNotice(r) !== null
        if (r.kind === 'browser_shape_changed') return r.recordId === '' && shapeNotice(r) !== null
        if (r.kind === 'browser_pc_ready') return r.recordId === '' && pcReadyNotice(r) !== null
        if (r.kind === 'browser_login_waiting') return r.recordId === '' && loginWaitNotice(r) !== null
        if (r.kind === 'connection_broken') return r.recordId === '' && keyRefusedNotice(r) !== null
        if (r.kind === 'entrusted_reminder') return r.recordId === '' && reminderNotice(r) !== null
        if (r.kind === 'site_watch') return r.recordId === '' && watchNotice(r) !== null
        if (r.kind === 'run_question') return r.recordId === '' && questionNotice(r) !== null
        if (r.kind === 'step_not_started') return r.recordId === '' && (deps.stepNotStartedNoticeOf?.(member, r.dedupeKey) ?? null) !== null
        if (r.kind === 'ok_waiver') return r.recordId === '' && waiverNotice(r) !== null
        // After a restore (deployment.md): only while the member is an owner / admin (they alone can resume).
        if (r.kind === 'company_restored') return r.recordId === '' && hasFullAccess(member.role)
        // A refused push (push-check.md "Limits on receiving"): only while the member is an owner / admin.
        if (r.kind === 'push_refused') return r.recordId === '' && hasFullAccess(member.role)
        if (jobOccurrenceKinds.has(r.kind)) return r.recordId === '' && occurrenceNotice(r) !== null
        if (recordless.has(r.kind)) return r.recordId === ''
        const rec = recs.get(r.recordId)
        return rec !== undefined && rec.removedAt === null && readable(rec)
      })
      const shown = listed(visible)
      const types = currentTypes(handle.records)
      const names = deps.accounts.byIds([...new Set(shown.flatMap(r => [
        ...(r.actorId && r.actorKind !== 'external' ? [r.actorId] : []), ...(r.forUserId ? [r.forUserId] : []), ...(turns.get(r.id)?.waitingOn ?? []),
      ]))])
      // The company's clock decides what is still fresh enough for a Mac notification (`desktop`).
      const zone = zoneOf(member.companyId)
      const nowMs = clock.nowMs()
      const local = companyNow(nowMs, zone)
      const today = local.slice(0, 10)
      let counts: ReturnType<typeof turnCounts> | null = null
      const countsNow = () => (counts ??= turnCounts(member.companyId, handle, member.userId, (_, rec) => reader.record(rec), today))
      let aiToCheck: ReturnType<typeof aiChangesToCheck> | null = null
      const aiNow = () => (aiToCheck ??= aiChangesToCheck(member.companyId, handle, member.userId, (_, rec) => reader.record(rec), today))
      const dueStates = new Map(handle.records.states(shown.filter(r => r.kind === 'due_tomorrow' || r.kind === 'overdue').map(r => r.recordId)).map(st => [st.recordId, st]))
      // Settled (片付いた, shared/core/notification-settle.ts): only an unread notice of a settling kind, from the current
      // state of what it tells of (one read of the meetings' states; the jobs' answers above) — no ledger read, nothing
      // stored, the notice not marked read. Only items already visible get here: settling never shows or hides one.
      const meetingStates = new Map(handle.records.states(shown.filter(r => r.kind === 'minutes_arrived').map(r => r.recordId)).map(st => [st.recordId, st.state]))
      // A due's record in a final state of its type now (`due_tomorrow` / `overdue` settle then); null = not read.
      const finalNow = (recordId: string, final: readonly string[] | undefined): boolean | null => {
        const st = dueStates.get(recordId)
        return st && st.state !== null && final ? final.includes(st.state) : null
      }
      // `state_waiting`: whether the record left the state it entered at the notice's version.
      const leftState = (r: NotificationRow) => ledgerOf(r.recordId).some(e => e.version > r.recordVersion && e.fromState !== e.toState)
      // What such a notice was counted from, and whether the record holds another day now.
      const waitNow = (r: NotificationRow, def: TypeDefinition | undefined) => {
        const fields = [...new Set(Object.values(def?.waits ?? {}).flatMap(w => waitDateField(w) ?? []))]
        const st = fields.length === 0 ? undefined : handle.records.stateFields([r.recordId], fields)[0]
        return waitOfNotice(r.dedupeKey, def, ledgerOf(r.recordId).find(e => e.version === r.recordVersion)?.toState ?? null, st?.values ?? {})
      }
      // A day's notice is over once the next business day begins; of one record, also when that moved on.
      const waitOver = (r: NotificationRow, def: TypeDefinition | undefined): boolean => {
        const day = dayOfWaitsKey(r.dedupeKey)
        if (day !== null && nextBusinessDay(day, holidaysOf(member.companyId)) <= today) return true
        return !(Number(r.action) > 1) && (leftState(r) || waitNow(r, def)?.moved === true)
      }
      const notStarted = (r: NotificationRow) => (r.kind === 'after_meeting_not_started' ? deps.stillNotStarted?.(member, r.recordId) ?? null : null)
      const settledMark = (r: NotificationRow, now: NoticeSubjectNow) =>
        (r.readAt === null && noticeSettled(r.kind, now) ? { settled: true as const } : {})
      const items: NotificationItem[] = shown.map(r => {
        const read = r.readAt !== null
        if (r.kind === 'morning_summary') {
          const day = r.dedupeKey?.split(':')[1] ?? ''
          // Built when read: today's shows the turn as it is now; an older one only says what it was.
          const text = day === today ? morningText(countsNow(), aiNow()) : `${dueText(day)}の「今日のあなたの番」（朝の知らせ）`
          const desktop = day === today && !read && local.slice(11, 16) < MORNING_SUMMARY_UNTIL && (countsNow().total > 0 || aiNow().total > 0)
            ? { title: text, body: 'やることの一覧で確かめてください' } : undefined
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read, ...(desktop ? { desktop } : {}) }
        }
        if (r.kind === 'job_paused') {
          const job = jobNotice(r) as { name: string; reason: string; state: string | null }
          const why = job.reason === 'OWNER_LEFT' ? '責任者が会社を離れました。新しい責任者を決めてください' : '責任者の権限が変わり、仕事の範囲に足りなくなりました'
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text: `自動の仕事「${job.name}」を止めました：${why}`, createdAt: r.createdAt, read, ...settledMark(r, { jobState: job.state }) }
        }
        if (r.kind === 'company_restored') return restoredItem(r, member.companyId)
        if (r.kind === 'push_refused') return pushRefusedItem(r, personText(r.actorId, names))
        if (r.kind === 'job_chain_stopped') {
          const job = chainStopped(r) as { name: string; why: string }
          // Brought back once because it stayed stopped: since when (the stop's day, from its key), in company time.
          const since = r.action === CHAIN_STOP_REMINDED ? stopDay(r) : null
          const text = since
            ? `自動の仕事「${job.name}」は${since}から止まったままです（${job.why}）。次に見張るやることを選び直してください`
            : `自動の仕事「${job.name}」が止まっています（${job.why}）。次に見張るやることを選び直してください`
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read }
        }
        if (r.kind === 'job_day_limit') {
          // No meeting's name and no count (4b-4 §6-2): which meetings went without stays out of the inbox.
          const job = dayLimit(r) as { name: string }
          // The day it happened (company time, from its key), never 「今日」: it may be read days later.
          const day = /^\d{4}-\d{2}-\d{2}$/.test((r.dedupeKey ?? '').split(':')[2] ?? '') ? dueText((r.dedupeKey as string).split(':')[2]) : null
          const text = `自動の仕事「${job.name}」は${day ? `${day}、` : ''}1日の上限を超えたため、動かなかった会議があります。必要なら、その会議について AI に相談して作ってください`
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read }
        }
        if (r.kind === 'job_set_declined') {
          // Built now, never stored: the meeting's title (outside words, quoted) and the Skill's label for the reason.
          const d = setDeclined(r) as { meeting: string; reason: string }
          const text = `「${d.meeting}」では、AI はたたき台を作りませんでした（${d.reason}）。必要なら、その会議について AI に相談して作ってください`
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read }
        }
        if (r.kind === 'job_accept_needed') {
          const job = acceptNotice(r) as { name: string; contentChanged: boolean; choosesPlace?: boolean }
          const base = job.contentChanged
            ? `あなたが責任者の自動の仕事「${job.name}」の内容が変わりました。確かめて［引き受ける］を押してください（引き受けるまで動きません）`
            : `自動の仕事「${job.name}」の責任者になりました。内容を確かめて［引き受ける］を押してください（引き受けるまで動きません）`
          // Choosing the place outside needs an app that can (an older one shows no such button).
          const text = job.choosesPlace ? `${base}。できたものを置く先もそこで選びます（新しいアプリが必要です）` : base
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read }
        }
        if (r.kind === 'job_proposal') {
          // Built now, with no free text: the proposer (the notice's actor) and the job's name the server made.
          const job = proposalNotice(r) as { name: string }
          const text = `${personText(r.actorId, names)}から自動の仕事の案「${job.name}」が届いています。管理画面の「自動の仕事」で確かめてください`
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read }
        }
        if (r.kind === 'run_question') {
          const { questionId, text } = questionNotice(r)!
          return {
            id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, questionId, tellNow: marks.ofQuestion(member.companyId, questionId), createdAt: r.createdAt, read,
            ...(!read && nowMs - Date.parse(r.createdAt) < ASKED_DESKTOP_FRESH_MS ? { desktop: { title: text, body: '開いて確かめてください' } } : {}),
          }
        }
        if (r.kind === 'step_not_started') {
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text: deps.stepNotStartedNoticeOf?.(member, r.dedupeKey) as string, createdAt: r.createdAt, read }
        }
        if (r.kind === 'ok_waiver') {
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text: waiverNotice(r) as string, createdAt: r.createdAt, read }
        }
        if (r.kind === 'browser_shape_changed') {
          return shapeItem(r)
        }
        if (r.kind === 'browser_login_waiting') {
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text: loginWaitNotice(r) as string, createdAt: r.createdAt, read }
        }
        if (r.kind === 'connection_broken') {
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text: keyRefusedNotice(r) as string, createdAt: r.createdAt, read }
        }
        if (r.kind === 'entrusted_reminder') {
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text: reminderNotice(r) as string, createdAt: r.createdAt, read }
        }
        if (r.kind === 'site_watch') {
          const { text, recordId } = watchNotice(r)!
          // What was waited for is worth a Mac notification while it is news.
          return {
            id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, watchRecordId: recordId, createdAt: r.createdAt, read,
            ...(!read && nowMs - Date.parse(r.createdAt) < ASKED_DESKTOP_FRESH_MS ? { desktop: { title: '見守りのお知らせ', body: text } } : {}),
          }
        }
        if (r.kind === 'browser_pc_ready') {
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text: pcReadyNotice(r) as string, createdAt: r.createdAt, read }
        }
        if (r.kind === 'job_proposal_returned') {
          const p = returnedNotice(r) as { name: string; reason: string }
          const text = `出した自動の仕事の案「${p.name}」は差し戻されました（理由：${p.reason}）。必要なら、AI にもう一度頼んでください`
          return { id: r.id, kind: r.kind, recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read }
        }
        if (jobOccurrenceKinds.has(r.kind)) {
          const occ = occurrenceNotice(r) as { name: string; dueSlot: string; outcomeCode: string | null; state?: string; actingUserId?: string | null }
          // The reason it was written with (key `<kind>:<job>:<occurrence>:<retries>:<code>[:<cause>]`, B PR 5b): a later
          // 「もう一度」 clears the occurrence's own code. A key without one (written before) reads the occurrence's.
          const parts = (r.dedupeKey ?? '').split(':')
          const written = parts[4]
          const outcomeCode = written && /^[A-Z_]{1,40}$/.test(written) ? written : occ.outcomeCode
          // Why, as known when it was written (UX review 12/23): whose ACB, named to anyone else, 「あなたの」 to that person.
          const cause = isJobStopCause(parts[5]) ? parts[5] : null
          const acting = occ.actingUserId ?? null
          const named = acting !== null && acting !== member.userId ? deps.accounts.byIds([acting]).get(acting) : undefined
          const whose = acting === null ? null : acting === member.userId ? 'あなたの' : named ? `${named.name || named.email}さんの` : '責任者の'
          const text = jobOccurrenceText(r.kind, { ...occ, outcomeCode }) + (cause && whose ? `。${jobStopCauseText(cause, whose)}` : '')
          return { id: r.id, kind: r.kind as NotificationKind, recordId: '', recordType: '', recordTitle: '', version: 0, text, createdAt: r.createdAt, read, ...settledMark(r, { occurrenceState: occ.state ?? null }) }
        }
        const rec = recs.get(r.recordId) as RecordRow
        const def = types.get(rec.type)?.definition
        let text: string
        let desktop: NotificationItem['desktop']
        if (r.kind === 'due_tomorrow') {
          const { due, when } = dueTomorrowWords(r, companyNow(Date.parse(r.createdAt), zone).slice(0, 10))
          text = when === '明日' ? `「${rec.title}」は明日（${dueText(due)}）が期限です` : `「${rec.title}」の期限は${dueText(due)}です（その前の最後の営業日のお知らせ）`
          const st = dueStates.get(rec.id)
          let current: string | null = null
          try { current = st ? str((JSON.parse(st.fields) as Record<string, LedgerValue>).due) : null } catch { current = null }
          // Still before the due's day, still this due, not finished.
          if (!read && st && st.state !== null && !def?.final.includes(st.state) && current === due && today < due.slice(0, 10)) {
            const now = dueTomorrowWords(r, today).when
            desktop = { title: now === '明日' ? '明日が期限です' : `${now}が期限です`, body: rec.title }
          }
        } else if (r.kind === 'state_waiting') {
          const entry = ledgerOf(rec.id).find(e => e.version === r.recordVersion)
          const many = Number(r.action)
          const of = waitNow(r, def)
          text = many > 1 ? isWaitsBeforeKey(r.dedupeKey) ? waitsBeforeText(rec.title, def?.label, many) : waitsOfDayText(rec.title, many) : waitText(rec.title, def, of?.wait ?? null, {
            state: entry?.toState ?? null, standing: !leftState(r), due: of?.due ?? null, moved: of?.moved === true, ...(entry ? { since: dueText(companyNow(Date.parse(entry.at), zone)) } : {}),
          })
        } else {
          text = textOf(r, rec, def, handle, names)
          if (r.kind === 'asked' && !read && nowMs - Date.parse(r.createdAt) < ASKED_DESKTOP_FRESH_MS) {
            desktop = { title: `${personText(r.actorId, names)}から頼まれました`, body: rec.title }
          }
          // However long ago it was written (the app gathers it for the next morning): it is there only while it is still so.
          if (r.kind === 'after_meeting_not_started' && !read && notStarted(r) === true) {
            desktop = { title: '会議のあとの準備が始まっていません', body: rec.title }
          }
          if (r.kind === 'nudged' && !read && nowMs - Date.parse(r.createdAt) < NUDGE_DESKTOP_FRESH_MS) {
            desktop = { title: `${personText(r.actorId, names)}から催促が届きました`, body: rec.title }
          }
        }
        // The AI's automatic change: the operation for ［元に戻す］, and whether it was written back already.
        if (r.kind === 'ai_started' && turnNothing(r.id)) {
          return {
            id: r.id, kind: r.kind, recordId: rec.id, recordType: rec.type, recordTitle: rec.title, version: r.recordVersion,
            text: `AI が「${rec.title}」を読みました。直す所はありませんでした`, createdAt: r.createdAt, read: true, aiTurnOver: true,
          }
        }
        // What the AI prepared waits for a person: the row moves on to what waits and for whom.
        const turn = r.kind === 'ai_started' ? turns.get(r.id) : undefined
        const aiWaiting = turn !== undefined && turn.waitingOn.length > 0
        if (aiWaiting) text = aiTurnWaitingText(rec.title, turn, id => (id === member.userId ? 'あなた' : personText(id, names)))
        // The notice is written when the record becomes the AI's turn; its app starts the work later (one at a time, a few in
        // ten minutes). Until a run began or an AI wrote something, and while it is still the turn, only 「これから」 is true.
        const aiToStart = r.kind === 'ai_started' && !aiWaiting
          && !ledgerOf(rec.id).some(e => e.version > r.recordVersion && (e.actorKind === 'ai' || e.fromState !== e.toState))
          && !handle.aiRuns.madeSince({ kind: 'record', id: rec.id }, r.createdAt)
        if (aiToStart) text = text.replace(/を始めました$/, 'をこれから始めます')
        let aiChange: NotificationItem['aiChange']
        if (r.kind === 'ai_changed') {
          const op = handle.plugins.operation(r.dedupeKey?.slice('ai_changed:'.length) ?? '')
          if (op && op.recordId === rec.id) {
            // What it changed (the type's labels) and where it wrote: the inbox sums a row's changes up 「3か所直しました（顧客の台帳）」.
            const changes = ledgerOf(rec.id).find(e => e.version === r.recordVersion)?.changes ?? []
            const own = changes.filter(c => c.field !== 'state')
            const changed = own.map(c => def?.fields[c.field]?.label ?? c.field)
            // Each change as the member reads it (「確度 C（低）→ B（中）」「金額 800,000円 → 1,500,000円」).
            const shown = own.map(c => { const f = def?.fields[c.field]; return `${f?.label ?? c.field} ${shownValue(c.before, f)} → ${shownValue(c.after, f)}` })
            const place = placeOf(op.pluginId)
            // Every place it wrote, the outside system first (`place` stays for apps before `places`).
            const places = [...(place ? [place] : []), ...(deps.sheetsWrittenOf?.(member.companyId, op.pluginId, rec.id, r.recordVersion, changes.map(c => c.field), sheetReads) ?? [])]
            aiChange = { pluginId: op.pluginId, operationId: op.id, undone: op.undoneBy !== null, changed, ...(shown.length > 0 ? { shown } : {}), ...(place ? { place } : {}), ...(places.length > 0 ? { places } : {}) }
            if (aiChange.undone) text = `${text}（元に戻しました）`
          }
        }
        return {
          id: r.id, kind: r.kind as NotificationKind, recordId: rec.id, recordType: rec.type, recordTitle: rec.title,
          version: r.recordVersion, text, createdAt: r.createdAt, read, ...(r.forUserId ? { forUserId: r.forUserId } : {}), ...(desktop ? { desktop } : {}),
          ...(aiChange ? { aiChange } : {}), ...(aiWaiting ? { aiWaiting: true as const } : {}), ...(aiToStart ? { aiToStart: true as const } : {}), ...settledMark(r, { meetingState: meetingStates.get(rec.id) ?? null, recordFinal: finalNow(rec.id, def?.final), aiTurnEnded: r.kind === 'ai_started' ? turnOverAndDone(r.id) : null, waitOver: r.kind === 'state_waiting' ? waitOver(r, def) : null, stillNotStarted: notStarted(r) }),
        }
      })
      return ok({ available: true, unread: visible.filter(r => r.readAt === null && !turnNothing(r.id)).length, items })
    },

    /**
     * `POST /nudges` { recordId, to }: a colleague's nudge (催促, `nudged`; とまり N9 / D8). Called only from the
     * session route — the member's own press; the AI's token never reaches it. Sent only when, now:
     * the sender reads the record (else the answer of a record that does not exist), it is not finished and waits
     * for `to` (its assignee or next actor, not the sender), `to` is a member who reads it, and `to` has had no
     * nudge about it this company day (`nudged:<record>:<day>`, the unique dedupe index decides — also when two
     * presses race). Nothing of the card's words is stored: the text is built when `to` reads (and only while
     * they still read the record). Not handed to `outside` (Slack): it is a notice inside ACB.
     */
    nudge(member: Member, body: unknown): Outcome<NudgeResult> {
      const b = body as Record<string, unknown> | null
      if (typeof b !== 'object' || b === null || Array.isArray(b) || Object.keys(b).length !== 2) return refuse('bad-request', BAD_NUDGE, { code: 'BAD_REQUEST' })
      const { recordId, to } = b
      if (typeof recordId !== 'string' || !NUDGE_RECORD_ID.test(recordId) || typeof to !== 'string' || !NUDGE_USER_ID.test(to)) {
        return refuse('bad-request', BAD_NUDGE, { code: 'BAD_REQUEST' })
      }
      const notFound = refuse('not-found', 'このやることは見つかりません', { code: NUDGE_REFUSALS.notFound })
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return notFound
      const scopes = handle.scopes.listWithRules()
      const rec = handle.records.byIds([recordId])[0]
      if (!rec || rec.removedAt !== null || !recordReader(member, scopes, deps.concerned).record(rec)) return notFound
      const retired = deps.typeRetirement?.(member.companyId, rec.type) ?? null
      if (retired) return refuse('conflict', TYPE_RETIREMENT_WORDS[retired].nudge, { code: TYPE_RETIREMENT_WORDS[retired].refusal.code })
      if (deps.noticeOff?.(member.companyId, 'nudged', rec.type)) return refuse('conflict', FEATURE_OFF.error, { code: FEATURE_OFF.code })
      const st = handle.records.states([rec.id])[0]
      const def = currentTypes(handle.records).get(rec.type)?.definition
      let fields: Record<string, LedgerValue> = {}
      try { fields = st ? JSON.parse(st.fields) as Record<string, LedgerValue> : {} } catch { fields = {} }
      // Whom it waits for now: the next actor, else the assignee (as an absentee's stop and Slack's turn DM), never in a
      // state that waits for nobody (`noTurnStates`: final, the AI's turn, a proposal).
      const waitsFor = to !== member.userId && (str(fields.next_actor) ?? str(fields.assignee)) === to
      if (!st || st.state === null || !def || noTurnStates(def).has(st.state) || !waitsFor) {
        return refuse('conflict', 'このやることは今この人を待っていないため、知らせられません', { code: NUDGE_REFUSALS.notWaiting })
      }
      const role = deps.roleOf(member.companyId, to)
      if (role === null || !recordReader({ companyId: member.companyId, userId: to, role }, scopes, deps.concerned).record(rec)) {
        return refuse('conflict', 'この人はこのやることを見られないため、知らせられません', { code: NUDGE_REFUSALS.cannotRead })
      }
      const now = clock.now()
      const day = companyNow(clock.nowMs(), zoneOf(member.companyId)).slice(0, 10)
      const row: NotificationRow = {
        id: deps.ids.newId(), userId: to, kind: 'nudged', recordId: rec.id, recordVersion: st.version, action: '',
        actorId: member.userId, actorKind: 'human', dedupeKey: `nudged:${rec.id}:${day}`, createdAt: now, readAt: null,
      }
      if (handle.notifications.insert([row]).length === 0) {
        return refuse('conflict', 'この人には、このやることについて今日はもう知らせています', { code: NUDGE_REFUSALS.alreadyToday })
      }
      if (kindsOf(handle, to).nudged) { try { deps.push(member.companyId, [to]) } catch { /* their own check catches up */ } }
      return ok({ sent: true })
    },

    /** `POST /me/notifications/read`: { ids } or { all: true } — the member's own only. */
    markRead(member: Member, body: unknown): Outcome<{ changed: number }> {
      const b = body as Record<string, unknown> | null
      if (typeof b !== 'object' || b === null || Array.isArray(b)) return refuse('bad-request', BAD_READ, { code: 'BAD_REQUEST' })
      const handle = companyData.forCompany(member.companyId)
      if (b.all === true && Object.keys(b).length === 1) return ok({ changed: handle.notifications.markRead(member.userId, null, clock.now()) })
      const ids = b.ids
      if (Object.keys(b).length !== 1 || !Array.isArray(ids) || ids.length > READ_IDS_MAX || !ids.every(i => typeof i === 'string' && i.length > 0 && i.length <= 100)) {
        return refuse('bad-request', BAD_READ, { code: 'BAD_REQUEST' })
      }
      const changed = handle.notifications.markRead(member.userId, ids as string[], clock.now())
      // The member's other PCs re-read (the unread dot goes away there too).
      if (changed > 0) { try { deps.push(member.companyId, [member.userId]) } catch { /* their own check catches up */ } }
      return ok({ changed })
    },

    settings(member: Member): Outcome<NotificationSettings> {
      return ok({ kinds: kindsOf(companyData.forCompany(member.companyId), member.userId) })
    },

    /** `PUT /me/notifications/settings` { kinds: { <kind>: boolean } } — kinds left out keep their value. */
    setSettings(member: Member, body: unknown): Outcome<NotificationSettings> {
      const b = body as Record<string, unknown> | null
      if (typeof b !== 'object' || b === null || Array.isArray(b) || Object.keys(b).length !== 1) return refuse('bad-request', BAD_SETTINGS, { code: 'BAD_REQUEST' })
      const k = b.kinds as Record<string, unknown> | null
      if (typeof k !== 'object' || k === null || Array.isArray(k)) return refuse('bad-request', BAD_SETTINGS, { code: 'BAD_REQUEST' })
      for (const [name, value] of Object.entries(k)) {
        if (!isNotificationKind(name) || typeof value !== 'boolean') return refuse('bad-request', BAD_SETTINGS, { code: 'BAD_REQUEST' })
      }
      const handle = companyData.forCompany(member.companyId)
      const kinds = { ...kindsOf(handle, member.userId), ...(k as Partial<Record<NotificationKind, boolean>>) }
      handle.notifications.setSettings(member.userId, JSON.stringify(kinds), clock.now())
      try { deps.push(member.companyId, [member.userId]) } catch { /* their own check catches up */ }
      return ok({ kinds })
    },
  }
}

export type NotificationService = ReturnType<typeof createNotificationService>
