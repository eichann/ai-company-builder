/**
 * API contract of the notices (知らせ, stage 2 S5, `.claude/rules/notifications.md`):
 * what happened that concerns the member — the core app draws them under the
 * title bar's bell (plugins never draw a notice). Kept on the server per
 * company × member with their read state, so two PCs agree. A notice holds
 * only what happened (kind, record, version, actor); its text is built when it
 * is read, and only for a record the member can read now.
 */

import type { BrowserAccessRequestState } from './browser-access-requests'

/**
 * The kinds of notice. A member turns each on or off; `NOTIFICATION_DEFAULTS`
 * is the owner's first setting (E-25: completion of what you asked, approval
 * results and a due pushed back are on; others' affairs are off). What you asked
 * coming back to you (受けられない, task v5) counts as its result: on. What you
 * asked being accepted (引き受ける, task v7) and still waiting for acceptance
 * after a business day (the server clock) are on too (owner decision 2026-11-01).
 */
export const NOTIFICATION_KINDS = [
  'request_done',
  'request_accepted',
  'ok_completed',
  'request_returned',
  'approval_result',
  'due_changed',
  'overdue',
  'ai_turn_stuck',
  'wait_over',
  'acceptance_waiting',
  'delegate_stopped',
  // Noticing one's own turn without Slack (owner decision 2026-11-03): asked of you, the business
  // morning's 「今日のあなたの番」, a due on the next business day.
  'asked',
  'morning_summary',
  'due_tomorrow',
  // Stage 3–4 lanes (plan 段階3・4a・4b 並行): each lane adds its kinds only right
  // below its own marker; the line under each block stays unchanged.
  // lane A ▼
  // A connector's service does not accept its key (services/plugins/plugin-key-refusals.ts): to owners / admins only,
  // once when it begins (key `connection_broken:<connector>:<day>`), about no record; built when read, shown only while
  // it still stands. An app built before it drops a recordless kind it does not know.
  'connection_broken',
  // ── lane A ▲
  // lane B ▼ (reserved: reply_arrived, intake_unsure, follow_up_ready)
  // The inbox (inbox.md): their reply came to a 返事のお願い; a message waits for its owner's 確認.
  'reply_arrived',
  'intake_unsure',
  // The member's own AI made them a task from a message that came in (owner FB #13): told although
  // their AI was the actor. An app released before it shows the server's text and lists no switch.
  'from_message',
  // The member's own AI completed a task their reply finished (owner FB #19): told although their AI
  // was the actor, with ［元に戻す］ (the undo of that entry). An app released before it shows the text.
  'replied_done',
  // Mail and the mailbox (owner decision 2026-11-05, inbox.md "Mail archived in the mailbox"): a mail
  // archived in Gmail closed its 来た連絡 here; a 来た連絡 closed here archived its mail in Gmail. Both
  // with ［元に戻す］. An app released before it shows the server's text, without the button.
  'mail_left_inbox',
  'mail_archived',
  // A meeting time her own reply settled, put on her own calendar (owner decision 2026-12-16, inbox.md "A meeting time
  // settled by her reply"), with ［元に戻す］ (the event deleted). An app released before it shows the server's text.
  'calendar_added',
  // No event put for that time: her calendar had something else over it by then (owner decision 2026-12-16, inbox.md
  // "A meeting time the AI chose for a reply"). A line only, no undo. An app released before it shows the server's text.
  'calendar_not_added',
  // ── lane B ▲
  // lane C ▼ (reserved: role_unassigned)
  // ── lane C ▲
  // A meeting's minutes arrived (minutes.md "Meetings for their attendees"): once per meeting, to
  // each member on its list. An app released before it shows the server's text and lists no switch.
  'minutes_arrived',
  // An AI changed a record the member is the assignee of, automatically (a plugin operation applied
  // with `auto` fields, nobody approved it; owner decision 2026-11-06): what changed, the AI's reason
  // and ［元に戻す］. Told although their own AI was the actor. An app released before it shows the text.
  'ai_changed',
  // An AI started its own turn on a record the member is the assignee of (moved it into a state only the AI acts in, such
  // as a deal's 「商談のあと」 after its minutes were read): 「AI が「…」の「商談のあとを反映する」を始めました」. Told although
  // their own AI was the actor; its `ai_changed` notices follow on the same row. An app released before it shows the text.
  'ai_started',
  // A scheduled job paused by the server because its responsible person left the company or lost the
  // rights it needs (jobs.md): to owners / admins only, about no record. An app released before it
  // drops a notice with no record (its parser wants a record id) and only counts it as unread.
  'job_paused',
  // An occurrence of a scheduled job that did not run (jobs.md "Notices"): its time ran out before it ran
  // (`job_expired`), the responsible person was absent that day (`job_skipped`, D5: no delegate runs it),
  // or its work could not be done (`job_failed`). To the responsible person and the job's creator while
  // they may see the job; about no record. No notice when it ran (D9: the やること it made is the notice).
  'job_expired',
  'job_skipped',
  'job_failed',
  // Stage 4a, owner decision ①: an event job's chain of watched records stopped (the day's limit — its one notice —, an
  // absence, a pause, a change…). To its responsible person and the job's creator while an owner / admin, once per stop; about no record:
  // the cause is built when read (a record-side cause in full only for someone who reads the record).
  'job_chain_stopped',
  // 4b-4 PR2: a set watch (「これから来る、条件に合うもの全部」) went past its day's limit, so some meetings got no proposal draft today
  // (jobs.md "The set watch (schema 5)"). To its responsible person only, once per job and company day (key
  // `job_day_limit:<job>:<day>`), about no record; never a meeting's name or a count. An app released before it keeps an unknown
  // kind as it does every recordless one.
  'job_day_limit',
  // 4b-4 PR3: a set watch's AI judged that a meeting needs no draft now (見送る). To its responsible person only, once per
  // occurrence (key `job_set_declined:<job>:<occurrence>`), about no record; its words — the meeting's name and the reason's —
  // are built when read and the notice is shown only while the reader is that occurrence's responsible person and reads the
  // meeting now (never stored, never shown after access is lost). An app released before it keeps an unknown kind as waiting.
  'job_set_declined',
  // A version of a scheduled job was approved that its responsible person must accept (jobs.md "The
  // acceptance notice", PR 4): to them only, about no record, shown while it still waits for them.
  'job_accept_needed',
  // A member submitted a proposal for a time job from the AI chat (jobs.md "Member proposals"): to every owner / admin, one
  // per proposal and recipient (key `job_proposal:<proposal>`), about no record; built when read, shown only while it is still
  // waiting and the reader is an owner / admin. An app released before it keeps an unknown kind as waiting for the member.
  'job_proposal',
  // A member's proposal was returned by an owner / admin (jobs.md "Member proposals"): to its proposer only, once per proposal
  // (key `job_proposal_returned:<proposal>`), about no record; worded when read with the fixed reason's words — never text.
  'job_proposal_returned',
  // The AI of a work asks a person (shared/core/run-questions.ts): to whoever's turn the question is — the work's person to
  // send it (or when it came back), the one asked to answer — once each (key `run_question:<question>:<told>`), about no
  // record; built when read, without the question or the work, and gone once the turn is over.
  'run_question',
  // The company's data was put back from a backup (deployment.md "After a restore"): scheduled jobs and the AI
  // were stopped; check the outside results before resuming. To owners / admins only, about no record. An app
  // released before it drops a notice with no record and only counts it as unread.
  'company_restored',
  // 「ブラウザ操作」: a site's thing could not be read whole by its map (agent-browser.md "The strict read's notice", design
  // memo §16-1): to every owner / admin, once per company × site × map version × thing (key
  // `browser_shape:<site>:<version>:<thing>`), about no record; built when read from the map's names and counts — never a
  // key name. An app released before it keeps an unknown kind as waiting for the member. Since redesign step ⑥ the same
  // kind also carries 「Skill の承認」's notices (key `browser_skill:waiting|text:<skill>:<hash>`, agent-browser.md "A
  // Skill's browser declaration and its approval"): one admin-only browser kind, so no app's bundle or settings list grows.
  'browser_shape_changed',
  // A colleague's nudge (催促, とまり N9 / D8 stage 2): a member pressed ［知らせる］ about a record that waits for the
  // recipient. Only by a person's own session (never an AI token), only to whom the record waits for (its next actor,
  // else its assignee; never final, the AI's turn or a proposal) who can read it, at most once per record × recipient × company day (key `nudged:<record>:<day>`). No
  // text is stored: built when read. An app released before it keeps it (it has a record) and shows the server's text.
  'nudged',
  // The server refused a member's sync (push-check.md "Limits on receiving"): its disk was under the floor (key
  // `push_refused:disk_low:<day>`, once per company day) or one push was over the size limit (key
  // `push_refused:too_large:<day>:<member>`, the member its actor). To owners / admins only, about no record; built when
  // read. An app built before it drops it (its watcher keeps a notice about no record only for the kinds it knows):
  // owners / admins see it once their app is updated; the refusal itself does not depend on it.
  'push_refused',
  // 「OK を省く」 (design 「承認から自動へ」 12/23, services/ok-waivers.ts): to the person who let a rule's OK be skipped, about
  // no record — the previous company day's writes that skipped it (key `ok_waiver:digest:<day>`, once per day) or the
  // waiver stopping by itself (`ok_waiver:stopped:<waiver>`: taken back too often, the plugin's rule changed). Built when
  // read; a digest counts only records the reader reads now. An app built before it drops a recordless kind it does not know.
  'ok_waiver',
  // 「ブラウザ操作」: an owner / admin made the member's registered PC usable (services/browser-devices.ts `tellMembers`): to that
  // member only, once per registration (key `browser_pc_ready:<registration>`), about no record; built when read with the PC's
  // name, shown only while that PC is still usable. Not written for an owner / admin's own PC (usable at once when they
  // register it). An app built before it drops a recordless kind it does not know.
  'browser_pc_ready',
  // 「ブラウザ操作」: a run of the member stopped at a site's sign-in and they had not come back for five minutes
  // (services/browser-runs.ts `loginWaits`): to that member only, once per run (key `browser_login_waiting:<run>`), about no
  // record; built when read, shown only while the run still waits for them. The one recordless kind also told outside ACB.
  // An app built before it drops a recordless kind it does not know.
  'browser_login_waiting',
  // 任せた催促 (services/mail/entrusted-reminders.ts): a round that did not go out, or an end the member did not choose. To the
  // one who entrusted it only, once each (key `entrusted_reminder:<id>:round:<n>` / `…:end:<why>`), about no record; built when
  // read, its title only while they read its record; also told outside ACB. An app built before it drops a recordless kind it does not know.
  'entrusted_reminder',
  // 見守り (services/site-watches.ts): what the member watches came about, its day passed, or it can no longer be seen. To
  // that member only, once each (key `site_watch:<id>:<n>`), about no record (`watchRecordId` opens the やること it hangs
  // on); built when read. An app built before it drops a recordless kind it does not know.
  'site_watch',
  // A record stayed in a state longer than its type's `waits` allow (shared/core/type-waits.ts): written by the server
  // clock in working hours, to the person fields the wait names who can read the record now, once per entry into the
  // state × wait × person (key `state_waiting:<record>:<entry version>:<wait>`). Settled once the record left that state.
  // An app released before it keeps it (it has a record) and shows the server's text.
  'state_waiting',
  // What a business begins after a meeting has not begun, and the server could not begin it by itself for half an hour
  // (services/plugins/plugin-steps.ts `startLate`): about the meeting, to whose turn its まとまり is, only when their ［もう一度］
  // on it would pass, once per reading or linking (key `after_meeting_not_started:<meeting>:<entry version>`). Settled once
  // it began or somebody went on by hand. An app released before it keeps it and shows the server's text.
  'after_meeting_not_started',
  // A business plugin's step that begins on what arrives from outside did not begin, or stopped: to the one whose record it
  // is, once a day per step (key `step_not_started:<several|left>:<plugin>:<step>:<day>`), about no record; built when read.
  'step_not_started',
  'others',
] as const
export type NotificationKind = typeof NOTIFICATION_KINDS[number]

export const isNotificationKind = (value: unknown): value is NotificationKind =>
  (NOTIFICATION_KINDS as readonly unknown[]).includes(value)

/** What each kind is called in the member's settings. */
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  request_done: '頼んだことが終わった・中止になった',
  request_accepted: '頼んだことを引き受けてもらえた',
  ok_completed: 'あなたの OK で完了になった',
  request_returned: '頼んだことが受けられないと戻ってきた',
  approval_result: '承認のお願いの結果（承認・差し戻しなど）',
  due_changed: '頼んだことの期限が変わった',
  overdue: '頼んだことが期限を過ぎた',
  ai_turn_stuck: '頼んだこと・自分の担当の AI の番が 24 時間進んでいない',
  wait_over: '待っている返事・届くものの見込みの日時が過ぎた（追いかけの番）',
  acceptance_waiting: '頼んだことが 1 営業日たっても引き受けられていない',
  delegate_stopped: '不在の人の代わりが受け持てないもの（部署の管理役へ）',
  asked: 'だれかから頼まれた（あなたが担当になった）',
  morning_summary: '営業日の朝の「今日のあなたの番」（件数だけ）',
  due_tomorrow: '担当していることの期限が次の営業日に来る（明日が期限）',
  // lane A ▼
  connection_broken: 'つなぎ先のサービスに鍵を断られた（管理者だけ）',
  // ── lane A ▲
  // lane B ▼
  reply_arrived: '返事を待っていた連絡に、相手から返事が来た',
  intake_unsure: '来た連絡を誰が受け持つか決めきれず、確かめてほしい',
  from_message: '来た連絡から、AI があなたのやることを作った',
  replied_done: 'あなたが返事をしたので、AI がやることを完了にした',
  mail_left_inbox: 'Gmail でアーカイブしたメールを、ACB でも閉じた',
  mail_archived: 'ACB で済んだメールを、Gmail でもアーカイブした',
  calendar_added: '返事で決まった打ち合わせの日時を、あなたのカレンダーに入れた',
  calendar_not_added: '返事で決まった日時に別の予定が入っていたので、カレンダーには入れなかった',
  // ── lane B ▲
  // lane C ▼
  // ── lane C ▲
  minutes_arrived: '出た会議の議事録が届いた',
  ai_changed: '担当している記録を AI が自動で変えた（元に戻せます）',
  ai_started: '担当している記録で、AI が自分の番の仕事を始めた（議事録を読んで反映するなど）',
  job_paused: '自動の仕事が止まった（責任者が会社を離れた・権限が変わった。管理者だけ）',
  job_expired: '自動の仕事の回が、期限までに動かなかった',
  job_skipped: '自動の仕事の回を、責任者の不在で見送った',
  job_failed: '自動の仕事の回が、うまくできなかった',
  job_chain_stopped: '出来事で動く自動の仕事が止まり、見張るやることの選び直しが要る',
  job_day_limit: '自動の仕事が1日の上限を超え、今日は動かなかった分がある',
  job_set_declined: '自動の仕事の AI が、会議のあとのたたき台を今は作らないと判断した',
  job_accept_needed: 'あなたが責任者の自動の仕事が承認され、受け取りが要る',
  job_proposal: '社員から自動の仕事の案が届いた（管理者だけ）',
  run_question: 'AI からの質問で、あなたの番が来た',
  job_proposal_returned: '出した自動の仕事の案が差し戻された',
  company_restored: '会社のデータをバックアップから戻したため、自動の仕事を止めた（管理者だけ）',
  browser_shape_changed: 'ブラウザ操作で管理者の確かめが要る（サイトの形・Skill。管理者だけ）',
  nudged: '担当していることについて、社内の人から催促が届いた',
  push_refused: 'サーバーが同期を受け取れなかった（空き容量・一度に送れる量。管理者だけ）',
  ok_waiver: 'OK を省いて決まったもの（1日1回）と、OK を省くのをやめたとき',
  browser_pc_ready: '登録した PC を、管理者がブラウザ操作に使えるようにした',
  browser_login_waiting: 'ブラウザの仕事が、サイトのログインで止まっている',
  entrusted_reminder: '任せた催促が止まった・送らなかった',
  site_watch: '見守っていた件に動きがあった・期限が過ぎた・確かめられない',
  state_waiting: '業務の記録が、決めた時間がたっても次へ進んでいない',
  after_meeting_not_started: '会議のあとに始まるはずの準備が、始まっていない',
  step_not_started: '外のサービスからの知らせで始まる仕事を、AI が進められなかった',
  others: 'そのほかの動き（担当になった・差し戻された・中止されたなど）',
}

/** The owner's first setting (E-25). */
export const NOTIFICATION_DEFAULTS: Record<NotificationKind, boolean> = {
  request_done: true,
  request_accepted: true,
  ok_completed: true,
  request_returned: true,
  approval_result: true,
  due_changed: true,
  overdue: true,
  ai_turn_stuck: true,
  wait_over: true,
  acceptance_waiting: true,
  delegate_stopped: true,
  asked: true,
  morning_summary: true,
  due_tomorrow: true,
  // lane A ▼
  connection_broken: true,
  // ── lane A ▲
  // lane B ▼
  reply_arrived: true,
  intake_unsure: true,
  from_message: true,
  replied_done: true,
  mail_left_inbox: true,
  mail_archived: true,
  calendar_added: true,
  calendar_not_added: true,
  // ── lane B ▲
  // lane C ▼
  // ── lane C ▲
  minutes_arrived: true,
  ai_changed: true,
  ai_started: true,
  job_paused: true,
  job_expired: true,
  job_skipped: true,
  job_failed: true,
  job_chain_stopped: true,
  job_day_limit: true,
  job_set_declined: true,
  job_accept_needed: true,
  job_proposal: true,
  job_proposal_returned: true,
  run_question: true,
  company_restored: true,
  browser_shape_changed: true,
  nudged: true,
  push_refused: true,
  ok_waiver: true,
  browser_pc_ready: true,
  browser_login_waiting: true,
  entrusted_reminder: true,
  site_watch: true,
  state_waiting: true,
  after_meeting_not_started: true,
  step_not_started: true,
  others: false,
}

/**
 * The kinds about no single record: `recordId`, `recordType` and `recordTitle`
 * are '' (the morning summary opens the task list).
 */
/**
 * Notices whose row offers ［元に戻す］: the undo of exactly the entry they tell of (the server refuses
 * when something changed since). `replied_done`: the member's own AI completed their task;
 * `mail_left_inbox` / `mail_archived`: the inbox closed a mail / archived it in the mailbox (its
 * assignee may undo those: `UNDO_BY_ASSIGNEE`); `calendar_added`: a meeting time her reply settled put on her calendar
 * (its undo deletes the event).
 */
export const UNDOABLE_NOTIFICATION_KINDS: readonly NotificationKind[] = ['replied_done', 'mail_left_inbox', 'mail_archived', 'calendar_added']

export const RECORDLESS_NOTIFICATION_KINDS: readonly NotificationKind[] = ['morning_summary', 'connection_broken', 'job_paused', 'job_expired', 'job_skipped', 'job_failed', 'job_chain_stopped', 'job_day_limit', 'job_set_declined', 'job_accept_needed', 'job_proposal', 'job_proposal_returned', 'run_question', 'company_restored', 'browser_shape_changed', 'push_refused', 'ok_waiver', 'browser_pc_ready', 'browser_login_waiting', 'entrusted_reminder', 'site_watch', 'step_not_started']

/** A scheduled job's occurrence notices (jobs.md "Notices"): key `<kind>:<job id>:<occurrence id>`. */
export const JOB_OCCURRENCE_NOTIFICATION_KINDS: readonly NotificationKind[] = ['job_expired', 'job_skipped', 'job_failed']

/** One notice as the member's app shows it. */
export interface NotificationItem {
  id: string
  kind: NotificationKind
  /** '' for a kind about no record (`RECORDLESS_NOTIFICATION_KINDS`). */
  recordId: string
  recordType: string
  /** The record's title now. */
  recordTitle: string
  /** The record's version the notice is about. */
  version: number
  /** Japanese, built when read. */
  text: string
  /**
   * The absent member it concerns (代わりの人): on a delegate's copy of the
   * absentee's notice, and on a stop told to a department manager.
   */
  forUserId?: string
  /**
   * Present while the app may show this notice as a Mac notification (E-27):
   * unread and still fresh by the company's clock (the morning summary until
   * 15:00 of its day, a due-tomorrow before the due's day, being asked within
   * 12 hours). The server's words; the app shows each notice id once.
   */
  desktop?: { title: string; body: string }
  /**
   * `ai_changed` only: the plugin operation the AI ran, for ［元に戻す］ (the operation's undo through the
   * member's session; the server re-checks everything). `undone`: it was written back already.
   */
  /**
   * `ai_started` only: the AI's turn is over and it changed nothing (「読みました。直す所はありませんでした」); sent as read.
   * An app released before it shows the text.
   */
  aiTurnOver?: true
  /**
   * `ai_started` only: what the AI prepared waits for a person (an approval still pending); the text says what waits and
   * for whom. An app released before it shows the text.
   */
  aiWaiting?: true
  /** `ai_started` only: no run of the AI began since (earlier work is ahead, or the app is closed); the text says 「これから」. */
  aiToStart?: true
  aiChange?: {
    pluginId: string; operationId: string; undone: boolean
    /** What it changed, by the type's field labels (state left out). Absent from a server before it. */
    changed?: string[]
    /**
     * Each change as the member reads it, in `changed`'s order: label, the value before → after (choices by their label,
     * money in yen). Absent from a server before it.
     */
    shown?: string[]
    /** Where it wrote outside, by the outside system's display name (「顧客の台帳」); absent when unknown. */
    place?: string
    /**
     * Every place it wrote, in order: the outside system, then the company spreadsheets already holding this version
     * (「顧客の台帳・係数表」). Absent from a server before it (then `place` alone) and when none is known.
     */
    places?: string[]
  }
  /**
   * An unread notice whose matter is settled now (`shared/core/notification-settle.ts`: the meeting was taken up
   * (read, being read or set aside), the occurrence ran afterwards, the job runs again): judged when read, never stored, not marked read. The
   * inbox counts it out of あなた待ち; an app released before it ignores it (counted as before).
   */
  settled?: true
  /**
   * `browser_shape_changed` only: the notice is of a 「サイトを使えるようにする」 request (types/browser-access-requests.ts).
   * `pending`: the reader may decide it; else it is the reader's own, decided. An app released before it shows the text;
   * `words`: the text for an app that has the card (absent: the text).
   */
  browserAccess?: { requestId: string; state: BrowserAccessRequestState; words?: string }
  /** `site_watch` only: the やること the watch hangs on, for opening it. */
  watchRecordId?: string
  /** `run_question` only: the question whose card it opens. */
  questionId?: string
  /**
   * `run_question` only: whether the work that waits for the answer has a due too near for the day's next gathering of Mac
   * notifications (services/notice-marks.ts); false: it may wait for it. Nothing else of that work is said: the reader may
   * not see it. Absent: a server before it, so not known. An app released before it ignores it.
   */
  tellNow?: boolean
  createdAt: string
  read: boolean
}

/** `GET /api/companies/:id/me/notifications`. */
export interface NotificationList {
  /** false while the company's records are off: no bell. */
  available: boolean
  /** Unread notices the member may see now (kinds turned on, records they can read). */
  unread: number
  /** Newest first, at most `NOTIFICATION_LIST_MAX`. */
  items: NotificationItem[]
}

export const NOTIFICATION_LIST_MAX = 50

/** `POST …/me/notifications/read`: these notices, or every one of the member's. */
export type NotificationReadRequest = { ids: string[] } | { all: true }

/** `GET|PUT …/me/notifications/settings`. */
export interface NotificationSettings {
  kinds: Record<NotificationKind, boolean>
}

/**
 * `POST …/nudges` (a colleague's nudge, `nudged`): the member's own press — a session, never the AI's token.
 * `to` is whom the card showed; the server sends only when the record still waits for that member.
 */
export interface NudgeRequest {
  recordId: string
  to: string
}

/** The answer: written now. A second press the same company day is refused (`NUDGE_REFUSALS.alreadyToday`). */
export interface NudgeResult {
  sent: true
}

/**
 * Why a nudge was not sent (the API error's `code`). The words name nothing the sender cannot already read: never a
 * folder, never what the recipient can read beyond this record.
 */
export const NUDGE_REFUSALS = {
  /** Records off, the record gone, or not the sender's to read: the same answer as a record that does not exist. */
  notFound: 'NUDGE_RECORD_NOT_FOUND',
  /** The record does not wait for `to` now (its next actor, else assignee; nobody when final, the AI's turn or a proposal), or `to` is the sender. */
  notWaiting: 'NUDGE_NOT_WAITING',
  /** `to` is not a member of the company now, or cannot read this record now. */
  cannotRead: 'NUDGE_RECIPIENT_CANNOT_READ',
  /** `to` was already nudged about this record today (company time). */
  alreadyToday: 'NUDGE_ALREADY_TODAY',
} as const
