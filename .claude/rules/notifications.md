---
paths:
  - "shared/types/notifications.ts"
  - "server/src/services/notifications.ts"
  - "server/src/routes/notifications.ts"
  - "server/src/ports/notifications.ts"
  - "server/src/adapters/sqlite/notifications.ts"
  - "server/tests/unit/notifications.test.ts"
  - "server/src/services/server-clock.ts"
  - "server/src/lib/server-clock-schedule.ts"
  - "server/tests/unit/server-clock.test.ts"
  - "client/shared/notifications-app.ts"
  - "client/electron/features/notifications/**"
  - "client/src/features/notifications/**"
  - "client/tests/notifications.test.ts"
  - "client/tests/title-bar-notices-ui.*"
  - "client/tests/ui/title-bar-notices.spec.ts"
  - "client/src/features/inbox/**"
  - "client/src/features/decide/**"
  - "client/shared/decide-inbox.ts"
  - "client/tests/inbox-ui.*"
  - "client/tests/ui/inbox.spec.ts"
  - "client/tests/ui/contact-card.spec.ts"
  - "shared/core/turn-timing.ts"
  - "shared/core/notification-settle.ts"
  - "server/tests/unit/notification-settle.test.ts"
  - "shared/core/insights.ts"
  - "shared/core/insight-words.ts"
  - "shared/types/insights.ts"
  - "server/src/services/insights.ts"
  - "server/src/routes/insights.ts"
  - "server/src/ports/insights.ts"
  - "server/src/adapters/sqlite/insights.ts"
  - "server/src/db/schema/insights.ts"
  - "server/tests/unit/insights*.test.ts"
  - "client/shared/insights.ts"
  - "client/electron/features/insights/**"
  - "client/src/features/insights/**"
  - "client/tests/insights-watch.test.ts"
  - "client/tests/insights-desktop.test.ts"
  - "client/tests/ipc-insights.test.ts"
  - "client/electron/features/tomari/desktop.ts"
  - "client/tests/tomari-desktop.test.ts"
---

# Notices (知らせ), 「あなたの番」 and the inbox (受け箱) (stage 2 S5; the inbox I1 / I2)

Owner design: 節目5 §11-29 (知らせの欄), §11-28 / §11-32 (タイトルバーの「あなたの番 N」),
E-25 (kinds on / off), E-27 (Mac notifications), A-2 (overdue), C-18 (24 h stuck AI turn).
「あなたの番」 = what waits for the member and stays until it is done (`GET /records/my-turn`,
`records.md`); 知らせ = what happened, gone once read. Both are drawn by the **core app only**;
a plugin can never draw a notice (§2-2).

## Server

- Tables (`db/schema/notifications.ts`, behind the company handle `notifications`, `ports/notifications.ts`):
  `notifications` (company, id, member, kind, record id, record version, ledger action, actor id
  + kind, `dedupe_key`, created, read) and `notification_settings` (company, member, kinds JSON).
  **No text, title, note or value is stored**: the text is built when the member reads.
- Written at the engine's existing notify points: the engine's `notify(companyId, userIds,
  change?)` now carries the ledger entry (`RecordChange`, `services/record-engine/types.ts`: engine
  create / act / undo, the service writer, the external writer). `composition.ts`
  `notifyRecords` sends the `records` signal as before and hands the entry to
  `services/notifications.ts` `recordChange`, which writes one notice per named member — **never
  the entry's actor (except their own AI handing them what someone else asked, `asked`, or what it made them from a message, `from_message`, below; the
  engine's `tell` names the member for an AI actor's entry for that), and only a member who can
  read the record now** (an owner-only record's
  notice reaches its owner alone, owners/admins included; `records.md`) — and pushes `{ kind: 'notifications', version }` to those who have that
  kind on. A failure there is logged and never fails the engine's write.
- **The recipient's 「使う記録」** (`tasks.md`; `hiddenFrom`, `record-switch-notices.ts`): asked per recipient before a notice
  is written (and in the morning counts). Left out: 会議 / 決めたこと; their own 来た連絡; a 返事のお願い the AI picked out
  (never `reply_arrived` / `wait_over`); a task of theirs they made themselves. What someone else asked of them, a department's
  message, 承認のお願い and 送るもの are always told. Test: `record-switch-rules.test.ts`.
- **Absence** (`records.md` "Absence and the delegate"; `coverOf` / `managersOf` injected): a
  notice to a member who is absent today is also written for their delegate (`for_user_id` =
  the absentee, additive; the text starts 「（Xさんの代わり）」) when the delegate can read the
  record. When the delegate cannot, or is absent too (no chains), and the entry now waits for the
  absentee, the managers of the absentee's departments who can read it get `delegate_stopped`
  (once per record × absentee × reason: 「Xさんの不在中、代わりの人が「…」を見られないため止まって
  います（権限が足りない）」 / 「Xさんも代わりの人も不在のため、「…」を受け持つ人がいません」). The
  server clock's `sweep` runs the same check over today's absences (an absence that began, a
  delegate who became absent), and so does adding an absence that has begun.
- Kinds (`shared/types/notifications.ts`, `noticeKind`; generic over types — final states and the
  `request` fields decide, plus the core `approval` type):
  `approval_result` (an approval's state changed, to its requester), `request_accepted` (what you
  asked left 引き受け待ち for the assignee's work — 「引き受ける」 or a change that accepted it; task v7,
  `records.md` "Acceptance"), `acceptance_waiting` (the server clock, below), `ok_completed` (completed on
  your OK), `request_done` (what you asked reached a final state), `request_returned` (what you
  asked came back to your turn — task v5 「受けられない」 — counted as its result), `due_changed`
  (`due` changed on what you asked), `overdue`, `ai_turn_stuck`, `wait_over` (the server clock, below), `reply_arrived` (the inbox: their reply came to a 返事待ち, to its assignee), `intake_unsure` (an interaction entered 確認待ち, to its owner; `inbox.md`), `from_message` and `replied_done` (below; all four on by default),
  `delegate_stopped` (an absentee's item reaches nobody, to the department manager; above),
  `minutes_arrived` (「議事録が届きました：「…」」, on by default: a meeting recorded `arrived`, or
  attendees joining it while still there, to each member on its list — the minutes service names
  them; once per meeting and member, `minutes_arrived:<record>`; `minutes.md`),
  `job_paused` (「定期の仕事「…」を止めました：…」, on by default, recordless like the morning summary: a scheduled
  job paused because its responsible person left or lost rights, to every owner / admin; key
  `job_paused:<job>:<reason>:<at>`; shown only while the reader is owner / admin — `jobs.md`),
  `company_restored` (「会社のデータをバックアップから戻したため、定期の仕事と AI を止めました。…」, on by default,
  recordless: written by `restorePause` after a restore to every owner / admin, key `company_restored:<at>`; shown only
  while the reader is owner / admin; opening it opens nothing; a Mac notification while unread — `deployment.md`
  "After a restore"), `push_refused` (「サーバーの空き容量が下限（10 GB）を下回ったため、メンバーの同期を受け取れていません。…」 /
  「〇〇さんの同期が、一度に送れる量の上限（20 GB）を超えたため、サーバーで受け取れませんでした。…」, on by default, recordless: git-http
  refused a push by its limits, to every owner / admin, key `push_refused:disk_low:<day>` / `push_refused:too_large:<day>:<member>`;
  shown only while the reader is owner / admin; opening it opens nothing; a Mac notification while unread for the disk —
  `push-check.md` "Limits on receiving"), `browser_shape_changed` (「ブラウザ操作：「…」の「…」の形が変わりました（…）。…地図の確かめが要ります」, on by
  default, recordless: a member's app could not read a site's thing whole by its map — to every owner / admin, once per
  company × site × map version × thing, key `browser_shape:<site>:<version>:<thing>`; built when read from the stored names
  and counts, never a key name; shown only while the reader is an owner / admin; the inbox's amber stop row —
  `agent-browser.md` "Plans of opened lines on the server"; since redesign step ⑥ it also carries 「Skill の承認」's notices,
  keys `browser_skill:waiting|text:<skill>:<hash>`, built by `browserSkills.noticeText` — `agent-browser.md` "A Skill's
  browser declaration and its approval"). **Also with records off**: `GET /me/notifications` then answers `available: false` with only
  these company notices (never a record's), and the app's watcher, seeing `/records/my-turn` 404, shows the inbox with
  those notices alone (`NoticesState.bellOnly`, no 「あなたの番」) when there is one, else nothing as before (`restore-pause.test.ts`,
  `client/tests/notifications.test.ts`),
  `job_expired` / `job_skipped` / `job_failed` (on by default, recordless: an occurrence of a scheduled job
  whose time ran out, skipped because its responsible person was absent, or whose やること could not be
  made — to the responsible person and the job's creator while an owner / admin; key
  `<kind>:<job>:<occurrence>`; text built when read, shown only while the reader may see the job, its
  name 「定期の仕事」 when not theirs to read — `jobs.md` "Notices"; no notice when it ran, D9),
  `job_set_declined` (「「<会議名>」では、AI はたたき台を作りませんでした（<理由>）。…」, on by default, recordless: a set watch's AI
  judged 見送る — to the occurrence's responsible person only, key `job_set_declined:<job>:<occurrence>`; built when read and
  shown only while they are that occurrence's responsible person and read the meeting as one of its people — else not shown
  nor counted; `jobs.md` "The set watch (schema 5)" "How a run ends"; an app before PR6 shows it as a notice that waits),
  `job_accept_needed` (「定期の仕事「…」の責任者になりました…「受け取る」を押してください」, on by default,
  recordless: a version approved that its responsible person must accept, to them only — never the
  approver —; 「…の内容が変わりました…」 when they had accepted an earlier version; key
  `job_accept_needed:<job>:<version>`; shown only while it still waits for them; opening it shows the app's
  「定期の仕事」 (so do a stopped chain, a returned proposal and a set watch's 見送る `job_set_declined`, whose ［作ってもらう］ is there: `jobs.md` "The set watch (schema 5)" "The app (PR6)"), while opening an occurrence's notice opens nothing — `jobs.md` "The acceptance notice"),
  `job_proposal` (「〇〇さんから定期の仕事の案「…」が届いています…」, on by default, recordless: a member submitted a proposal of a
  time job, to every owner / admin — one row per recipient, key `job_proposal:<proposal>`, a resend adds none; built when read,
  shown only while the proposal still waits and the reader is an owner / admin — `jobs.md` "Member proposals"),
  `job_proposal_returned` (「出した定期の仕事の案「…」は差し戻されました（理由：…）…」, on by default, recordless: to the proposer
  only, once per proposal, key `job_proposal_returned:<proposal>`; the reason a fixed code's words, never text; shown only to
  the proposer while it is returned — `jobs.md` "Member proposals"). The app's notice settings offer the owner /
  admin-only kinds (`job_proposal`, `job_paused`, `company_restored`, `browser_shape_changed`, `push_refused`; `ADMIN_ONLY_NOTICE_KINDS`) to owners / admins only (member
  proposals' PR C, owner decisions 2026-11-22),
  `asked`, `morning_summary`, `due_tomorrow` (below), `others` (everything else: the AI's
  「用意ができた」 / 「先に渡す」 when it is not a first hand-over, 「自分で進める」 of task v5, sent back,
  cancelled…). While a task is the AI's (`preparing`) nobody is told on create (engine rule); the
  assignee hears at the hand-over. **Defaults (E-25)**: all on except `others` (CC and others' affairs). A
  member switches kinds (`PUT /me/notifications/settings`); kept per company × member on the
  server, so both PCs agree. Kinds filter at read time (notices are always stored).
- **Noticing one's own turn without Slack** (owner decision 2026-11-03; all on by default, each
  switchable like the other kinds; no new counter — they are notices: the inbox's 新着, never its あなた待ち):
  - `asked` 「Aliceさんから「…」を頼まれました」 (`askedOf`): a request type's entry that leaves the
    member its assignee in a person's turn and either made them the assignee (a create, an
    `assign`; by a person or anyone's AI) or handed it over from a turn that told nobody
    (`noTurnStates`: the AI's preparation — also by the member's own AI —, a proposal; text +
    「（AI が用意しました）」). The asker is `requested_by`, else whoever made them the assignee —
    never the member. In 引き受け待ち the text adds 「引き受けるか、受けられないかを決めてください」.
    **Once per assignment**: dedupe key `asked:<record>:<version that made them the assignee>`,
    so a hand-over after a create that already told them, or a retried notify, writes nothing;
    the row's actor is the asker.
  - `from_message` 「来た連絡から、やることを作りました：「…」」 (`fromMessageOf`, owner FB #13): the
    member's **own AI** made a request **from a message that came in** (its create entry is their
    AI, the record has an origin link to a message: `messageOriginLinks`) and this entry leaves
    them its assignee in a person's turn — the create, or the AI's hand-over of its preparation.
    Told although their AI was the actor. Not a person's own create, not the AI's other actions
    (a later `assign` to themselves, a due changed), not a task from a message made for someone
    else (that one is `asked`). **Once per record** (`from_message:<record>`); several messages
    in a short time are separate notices (grouping them is a later step). No `desktop`: its due
    (`inbox.md` "A task from a message") puts it in this week's 「あなたの番」, whose new item is
    the Mac notification. An app released before it shows the server's text (the watcher keeps
    any kind with a record) and has no switch for it.
  - `replied_done` 「返事をしたので完了にしました：「…」」 (`repliedDoneOf`, owner FB #19, `inbox.md` "Tasks
    made from that message"): the member's **own AI** completed their task because their own reply
    finished it (ledger action `replied_done`, the inbox's reply check through the service writer, which
    names them in `notify` so they are told although their AI was the actor — the writer's `tell`
    keeps the actor only then). The inbox's row (新着) has **［元に戻す］** (`useInboxSlot`, `undoNoticedChange`
    → `tasks:undo` of that entry at the notice's version: the server refuses when something changed
    since); then 「元に戻しました」. Not a person's own completion, not the AI's other actions.
    Tests: `notifications.test.ts` 「a task the member's reply finished」, `tests/ui/title-bar-notices.spec.ts`
    (`?undo=1`) — mutation-checked.
  - `mail_left_inbox` 「Gmail ではアーカイブ済みのため、閉じました：「…」」 and `mail_archived` 「Gmail でも
    アーカイブしました：「…」」 (2026-11-05, `inbox.md` "Mail archived in the mailbox"): the inbox closed the
    owner's 来た連絡 because the mail left their mailbox inbox, or archived it there after they closed it
    (actor `INBOX_ACTOR`, ledger actions `left_inbox` / `archived_there`; the text uses the entry's note).
    Both rows have **［元に戻す］** like `replied_done` (`UNDOABLE_NOTIFICATION_KINDS`): the assignee may
    undo those entries (`UNDO_BY_ASSIGNEE`); undoing `archived_there` puts the mail back. On by default.
    Test: `tests/ui/title-bar-notices.spec.ts` (`?undo=mail`), `google-inbox-archive.test.ts` (the words).
  - `calendar_added` 「カレンダーに予定を入れました（12/23 10:00–10:30）：「…」」 (owner decision 2026-12-16, `inbox.md`
    "A meeting time settled by her reply"): a meeting time her own reply settled was put on her own calendar (actor
    `INBOX_ACTOR`, ledger action `calendar_added`, the text uses the entry's note), told to her alone — never passed on to
    her delegate while she is away (her own calendar; `absences.test.ts`). **［元に戻す］** like
    `mail_archived`, hers only (`UNDO_ONLY_BY_ASSIGNEE`): its undo deletes that event. On by default. The other lines of that feature (`calendar_noted`:
    「日程は読み取れませんでした」, the invitation won, no permission) are quiet. Test: `reply-schedules.test.ts`.
  - `calendar_not_added` 「予定が重なっていたので、カレンダーには入れませんでした（12/23 10:00–10:30）：「…」」 (owner
    decision 2026-12-16, `inbox.md` "A meeting time settled by her reply"): right before the event would be made her
    calendar had something else over the slot, so none was made (actor `INBOX_ACTOR`, ledger action `calendar_conflict`,
    the text uses the entry's note), told to her only — never to her absence delegate (her own calendar, as
    `calendar_added`). No ［元に戻す］ (nothing was done). On by default; a kind of the inbox
    feature (`features.ts`). Test: `reply-schedules.test.ts`.
  - `ai_changed` 「AliceさんのAIが「A社 研修」を自動で変えました：確度 B（中） → A（高）、次のアクション … 。
    理由：…」 (owner decision 2026-11-06, `aiChangedOf`; on by default): an AI's plugin operation applied
    **without approval** (`receipt.kind: written` with its operation id, no `approvedBy`) on a record
    whose **assignee** is the member — told although it was their own AI (an automatic step ran with
    nobody there), only while they can read the record (checked when written and when read), once per
    operation (`ai_changed:<operation id>`). Text built when read from the ledger entry: each field
    by its label (choices by `option_labels`) before → after, the AI's note as the reason (≤ 120
    characters); an attached create (a meeting logged) says it recorded to the connected service. The
    item carries `aiChange { pluginId, operationId, undone }`; the inbox's row has **［元に戻す］** while
    not undone — the app's `pluginOperations:undo` with the member's session (`undoNoticedAiChange`),
    which the server allows the assignee for exactly such a change (`plugins.md` 「変更前の値を書き戻す」)
    and re-checks like any undo; once written back the text ends 「（元に戻しました）」. An app released
    before it shows the text without the button (its watcher drops nothing it does not know).
  - `morning_summary` 「今日のあなたの番 5件（期限が今日 2件・期限を過ぎた 1件）」: the server clock,
    on a company business day (weekends, Japanese holidays, the company's days off: none) from
    `MORNING_SUMMARY_FROM` 08:30 until `MORNING_SUMMARY_UNTIL` 15:00 company time, one per member
    (`membersOf`) who is not absent today and has something in **this week's** 「あなたの番」
    (`waitingFor` with whom they cover, read with their reader, kept by `turnTiming` `now` —
    `shared/core/turn-timing.ts`, the title bar's items: a task not started with nothing to press and
    no due or a due after this week is not counted, owner decision 2026-11-03), key `morning_summary:<day>`. A
    server down until after 15:00 skips the day (no evening greeting). **No record and no counts
    stored** (`recordId` ''; `RECORDLESS_NOTIFICATION_KINDS`): the counts are built when read —
    today's shows 「あなたの番」 as it is now, an older one only 「11月4日の「今日のあなたの番」（朝の知らせ）」.
    Opening it shows the task list. **「AI が変えた・まだ確かめていない」** (owner decision 2026-11-06,
    `aiChangesToCheck`): today's text adds 「。AI が変えた・まだ確かめていない 2件：「A社」「B社」」 (up to
    `AI_CHANGES_NAMED` titles, then ほか) — the member's `ai_changed` notices since their last morning
    summary before today (all kept ones when there was none) that are not **確かめた**, about a record
    they read now. **確かめた** = the notice was read (its row opened in the inbox, which marks it read, or
    「すべて確認した」) or the change was written back (by anyone). Opening the record elsewhere does not
    count (simple and visible: the inbox's 新着 is the same state). A member with no turn but such
    changes still gets the morning notice (and its Mac notification).
  - `due_tomorrow` 「「…」は明日（11月5日）が期限です」: the server clock, from `DUE_TOMORROW_FROM`
    09:00 of **the last business day before the due's day** (`dueTomorrowDays`: today a business
    day, the due's day after today and not after the next business day — a Monday or
    after-holiday due is told on the business day before), to the assignee who can read it, the
    request not final (done / cancelled never), once per due value (`due_tomorrow:<record>:<due>`
    — a moved due is told again on its own eve).
  - Fresh ones carry `desktop: { title, body }` in the list answer — the server's clock decides
    what may still be a Mac notification: the morning summary of today, unread, before 15:00 and
    with something in the turn; 「明日が期限」 unread, before the due's day, the due unchanged, not
    final; `asked` unread within `ASKED_DESKTOP_FRESH_MS` (12 h). The new kinds are not handed to
    `outside` (Slack) from the clock; `asked` rows go there like the engine's other notices.
- Written by the server clock (below, `notifications.sweep`), with the same rule run again when
  the member reads as a safety net (same dedupe keys, so never twice): **overdue** (A-2) — a
  request the member asked of **someone else** (assignee set and not them), not final, to the
  requester **the next business morning in company time**: from 09:00 (`OVERDUE_NOTICE_HOUR`) of
  the first business day after the due's day (date-only or with a time alike; weekends, Japanese
  holidays and the company's holidays from the task settings skipped — `overdueMorning`; the zone
  from `timeZoneOf`, today `DEFAULT_COMPANY_TIME_ZONE` = Asia/Tokyo for every company, as
  `calendar.md`), once per due value (`overdue:<record>:<due>`); **stuck AI turn** (C-18) — same
  requester rule, the current state is an AI turn (`aiTurnStates`), and the record has not
  changed for 24 h; once per version. Types without `requested_by` (meeting) give no stuck
  notice. Only a requester who can read the record now gets either (an owner-only record's
  requester is its owner).
- `acceptance_waiting` (on by default): a request still in 引き受け待ち one business day after it
  began to wait — from the same time of day on the first business day after that day, company time,
  weekends and holidays skipped (`acceptanceReminderAt`) — to the requester (who can read it),
  once per wait (`acceptance_waiting:<record>:<version of the entry that began it>`). The sweep
  looks at up to `limit` waiting records per company; the read-time safety net uses the same rule.
- `wait_over` (on by default): the clock moved a wait that is over to the follow-up's turn — to
  the assignee (「…見込みの日時が過ぎました。追いかけてください」 / 「AI が追いかけを用意します」).
- `outside`: stage 3's Slack DMs (E-26) — called with the notices just written (kind, record,
  member; no text), bound in `composition.ts` to lane A's `services/slack-notices.ts`, which DMs
  only notices whose record now waits for the member (`slack-connector.md` "Notice DMs").
- Read access is checked **when read** (`recordReader` with today's rules): a record the member
  can no longer read (rules changed, private folder) or that was removed drops out of the list
  and of `unread`; nothing of it is shown. Records off → `{ available: false }` (no inbox, unless the company's own notices).
- **A colleague's nudge** (`nudged`, 催促; とまり design N9 / D8 stage 2, U1; on by default): 「Aliceさんから「…」の催促が
  届きました」 — a member's own press (`POST /nudges { recordId, to }`, `notifications.nudge`; the card that sends it is とまり's 「知らせる案」, `chat-and-agents.md`, through `notifications:nudge`).
  **Session only**: the route is `companyMember`, and the AI's routes (`/api/records-ai`, record tokens) have no nudge, so an
  AI never sends one. Sent only when, at the press: the sender reads the record (else 404 `NUDGE_RECORD_NOT_FOUND`, the same
  answer as a record that exists nowhere — also for another company's id), it waits for `to` now — its `next_actor`, else its `assignee` (as
  Slack's turn DM and an absentee's stop), not in a state of `noTurnStates` (final, the AI's turn, a proposal) — and `to`
  is not the sender (409 `NUDGE_NOT_WAITING`), `to` is a member who reads it now (409
  `NUDGE_RECIPIENT_CANNOT_READ`; the words name no folder), and `to` has had no nudge about it **this company day** (key
  `nudged:<record>:<YYYY-MM-DD company time>`, the unique dedupe index decides — two presses at once write one row; 409
  `NUDGE_ALREADY_TODAY`, whoever pressed first). A record of a 「見るだけ」 type: 409 `FEATURE_OFF`. The row is an ordinary
  notice (actor = the sender, `human`); **no text is stored** — the card's words are not sent; built when read, and gone with
  the record's read access like every record notice. Pushed (kind + version) to `to` only, while their switch is on;
  `desktop` while unread within `NUDGE_DESKTOP_FRESH_MS` (12 h). **Not handed to `outside`** (Slack): a notice inside ACB.
  An app released before it keeps it (it has a record id), shows the server's text as 「お知らせ」 新着 and its Mac
  notification, and lists no switch for it. Tests: `server/tests/unit/notifications.test.ts` 「a colleague's nudge」 (once per
  record × recipient × company day, company time; only to whom it waits for — the next actor first, never final or
  while the AI prepares; someone who left the company; records off; the recipient's read check, refusal
  naming nothing, gone once they lose it; the sender's read check = not found; another company's record; no words stored;
  never `outside`), `client/tests/notifications.test.ts` 「a notice of a kind this app does not know…」 (watcher + inbox with
  the nudge's shape and an unknown kind), the permission matrix (`POST …/nudges` + its `CROSS` body row) — mutation-checked.
- Notices older than 90 days are forgotten when the member next reads (`NOTIFICATION_KEEP_DAYS`).
- **Settled notices** (片付いた, 4b-4 「自動で読む・知らせ・受け箱の数」 第1.1版, owner decision D4: only the clear kinds):
  `GET /me/notifications` adds `settled: true` to an **unread** notice whose matter is over, by one table
  (`shared/core/notification-settle.ts`, `NOTICE_SETTLE_RULES`, pure) judged from the **current state** of what it tells
  of — never the ledger, nothing stored, the notice **not** marked read (`unread` unchanged), no row ever written or
  changed: `minutes_arrived` — the meeting was taken up: `received` / `reading` / `read` / `skipped` (someone pressed ［AI に読ませる］
  / ［読まない］; never `arrived` or `failed`, which waits for a person again; a meeting put back to `arrived` counts again;
  the records' states, one batch); `job_failed` / `job_expired` — that occurrence ran afterwards
  (`done` / `nothing`, only reached through 「もう一度」; `jobs.occurrenceNotice`'s `state`); `job_paused` — the job is
  `active` again (`jobs.noticeJob`'s `state`; retired or paused again stays); `due_tomorrow` / `overdue` (owner decision
  2026-12-02, memo 59 「済んだ連絡に明日が期限」) — the record is in a final state of its type now (`recordFinal`: done,
  cancelled, a 返事のお願い closed…; the records' states, the batch the due words already read; not read → never). Every other
  kind (what a requester is told: `acceptance_waiting`, `ai_turn_stuck`, `request_returned`…, and any kind not known) and a state that could not
  be read never settle (the safe side). Judged only on notices already visible to the member: settling never shows nor hides
  one. An app released before it ignores the field (counted as before). Tests: `tests/unit/notification-settle.test.ts`
  (the table, each kind's condition, unread and the rows unchanged, a read notice never marked),
  `notifications.test.ts` 「「明日が期限」 and 「期限を過ぎています」 settle once the thing is finished」 (a cancelled task's due notices),
  `job-occurrences.test.ts` 「past its expiry…」 and `jobs.test.ts` 「removing the member pauses…」 (the jobs' real states) —
  mutation-checked.

```
GET  /me/notifications            any member: their own → { available, unread, items ≤ 50 }
POST /me/notifications/read       { ids: [≤ 200] } | { all: true } — only the caller's rows change
GET  /me/notifications/settings   { kinds }
PUT  /me/notifications/settings   { kinds: { <kind>: boolean } } (unknown kind → 400)
POST /nudges                      { recordId, to } — a colleague's nudge (above): session only → { sent: true }
```

No user id in any path or body (except a nudge's `to`, checked against the record): the member comes from the session; another member's or another
company's notice id changes nothing (`changed: 0`). Marking read and changing settings push a bare
`notifications` signal to the member's own connections (their other PC re-reads).

## The server clock (stage 2 S14, owner decision 2026-11-01)

`services/server-clock.ts` (`createServerClock`, built in `composition.ts` as `serverClock`),
run by `lib/server-clock-schedule.ts` from `index.ts` — one scheduler per server process, 30 s
after start then every 5 minutes (`CLOCK_INTERVAL_MS`). **The AI never runs on the server**: the
clock only notices that a time has come, moves the turn through the service writer (its checks,
compare-and-set and ledger), and writes notices.

- **A wait that is over** (`WAIT_OVER` in `shared/core/core-types.ts`; today `task`): a record
  still in `waiting` whose `wait_until` has passed (a day: once it is over; a time: that minute,
  company time) moves — to `preparing` (the AI's turn: the AI drafts the follow-up, then
  「用意ができた」/「先に渡す」 as for any preparation) when the record's
  **assignee**'s own 自動で進める is on (their PC runs it: `autoRunFor`, within the company's
  `autoRun.enabled`; no assignee → the company's 初めの値; `tasks.md` "Each member's switches") and `preparing` is an AI turn of the type, else to `todo`
  (the assignee's turn); `next_actor` = the assignee; the assignee is told (`wait_over`). Ledger
  action `wait_over`, actor `CLOCK_ACTOR` (kind `external`, id `acb:clock`, source 「ACB の時計」
  — the history shows the source), note 「返事の見込み（11/6）を過ぎました」 (`waitOverNote`; the 経緯 shows
  it as the line). Since task version 12 every new 返事待ち has a `wait_until` (`records.md` "Task
  version 12"); a waiting task without one is never moved. No new action or state in the task type: the moves are listed
  in `SERVICE_TRANSITIONS.task`, and the service writer allows a type that is not service-owned
  only those state changes (never a field-only change). A task someone moved meanwhile is
  `stale` and left alone.
- **Scheduled jobs** (`jobs.md` "The clock"): `makeOccurrences` — every company first of all, records on
  or off (fast: no content, nothing outside), then `startJobRunner` starts the jobs' runner, which the
  clock never awaits (a slow company's mail or calendar never holds an occurrence up). This part has its
  own overlap guard and runs before the shared one: a pass still hanging on a company's mail never stops
  a later run's occurrences; `ClockRun.occurrences`.
- **「気になる動き」**: `securitySweep` — every company first, records on or off
  (`security-alerts.md`); `ClockRun.alerts` counts what it wrote.
- **Notices**: `notifications.sweep(companyId, limit)` (overdue, stuck AI turns, acceptance
  waiting, 「明日が期限」 and 「今日のあなたの番」, above; at most `limit` members per run for the
  summary, the ones already told today skipped through `usersWithKey`).
- **「ブラウザ操作」 recordings**: `expireBrowserRecordings` — every company, records on or off, deletes the recordings past
  their 30 days (`agent-browser.md` "Recording"); `ClockRun.recordingsDeleted`.
- **Expired content**: `expireContent` — the content store's retention, per company
  (`RecordContentEraser.eraseExpired`, reason `retention`; `records.md` "The content store").
- **Incoming mail**: `pollInbox` — the inbox's `pollCompany` (`inbox.md` "Connections"):
  connects the members the mail source can read, then reads each one's new mail as header facts
  and pointers (never the text), yielding between members; `ClockRun.mailRead` counts them.
- **Meetings**: `pollMeetings` — the minutes' `pollCompany` (`minutes.md` "Meetings for their
  attendees"): each member's calendar of the last 3 days with their own grant (a member without a
  usable one is refused locally), one members-only record per conference, yielding between members;
  `ClockRun.meetingsFound` counts the records made. Never the minutes' text. Run **after** every
  company's moves, notices, content and mail (a second pass), so a slow calendar never holds them
  up; capped per company and run (`minutes.md`). Test: `server-clock.test.ts`.
- **Safe to run again and after a restart**: everything is derived from stored rows (a moved
  task is no longer waiting; a notice's dedupe key is already there), so a second run writes
  nothing. A run while one is going returns `ran: false`. Per company and run at most 50 moves
  and 500 records looked at per notice kind (`CLOCK_LIMITS`; newest dues first, oldest waits
  first), a yield to the event loop between companies, each company through its own handle; one
  company's failure is logged (error name only) and the others run.

- `job_chain_stopped` (stage 4a, `jobs.md` "Event-triggered jobs" "A stopped chain"): an event job's chain stopped (the
  day's limit included: its one notice) — to its responsible person (always; plain words when they do not read the
  watched record) and to the job's creator only while an owner / admin who reads that record at that moment; once per
  stop, recordless; built when read and shown to anyone but the responsible person only while they still read the record
  (stage 4b-0.2, D7 = A: every stop is record-side; a non-reader gets no row, count or push). **A stop that stands for
  3 days** (`CHAIN_STOP_REMIND_AFTER_MS`), with the job not written since and the company's records on, brings the
  responsible person's own row back once — unread, dated now, its
  `action` set to `reminded` (`CHAIN_STOP_REMINDED`, the repository's `remindOnce` compare-and-set) and worded
  「…は11月18日から止まったままです（…）」; no new row, kind or key (`jobs.md` "A stopped chain"). An
  occurrence notice of an event occurrence reaches only those who read its record (and is shown only while they do); of a
  set watch's (4b-4 PR2) only those who also read its meeting and are one of its people.
- `job_day_limit` (4b-4 PR2, `jobs.md` "The set watch (schema 5)"): a set watch went past its day's limit — to its responsible
  person only (while a member), once per job and company day (key `job_day_limit:<job>:<day>`), recordless; built when read
  (`jobs.dayLimitNotice`) and shown only while the reader is the approved version's responsible person; it names the day from its
  key (never 「今日」), never a meeting's name or a count. An app that does not know the kind keeps it as any recordless one.

## The push signal

`PUSH_EVENT_KINDS` (`shared/types/agent-stop.ts`) gained `notifications`: kind + a fresh version
only, like `records` (`agent-stop.md` "The push channel"). Released apps know only `policy` /
`records`: `parsePushEvent` returns null for any other kind, the SSE parser reports it as
`dropped` and keeps reading (only an over-long line closes the connection), so they log it and
carry on. The app never acts on the signal itself: it only asks the server again.

**Who hears a `records` signal** (owner 2026-11-04: 「A さんが期限を変えたら、B さんの方もすぐ
更新されるべき（名前の載っていない、見られるだけの人にも）」): every member who **can read the changed
record now**, not only the people named on it — `services/record-signal.ts` (`recordChanged`,
the engine dep `RecordEngineDeps.recordChanged`, wired in `composition.ts`). Who reads it is
exactly `recordReader` (`recordReaders` in `services/record-access.ts`): an owner-only record
reaches its owner alone (owners and admins included in "nobody else"), a members-only record the
members on its list alone (an invitation reaches the newly added this way — no notice kind of its
own; `record-members.test.ts`), a private folder's record
only its readers, a member closed out of the folder nobody; the channel is per company. Sent on
every ledger entry the engine and its service / external writers make (create, act, undo, links,
file links, share, invite; a `quiet` service write sends this signal and no notice), the actor's other
PCs included. The notices (`notify` with the `RecordChange`) still go to the named people only.
Cost: only members with an open connection are evaluated (`PushChannel.listeners`), one
`recordReader` each per change, memberships in one query. The event is unchanged — kind + a fresh
version, no record id. Test: `server/tests/unit/record-signal.test.ts` (a reader not named hears
it, also when the actor is the only person named; closed folder, private folder, someone's
owner-only record, another company hear nothing; content-free) — mutation-checked.

## The app

- Main: `electron/features/notifications/watcher.ts` (`createNotificationsWatcher`) reads
  `/records/my-turn` and `/me/notifications` for the company on screen with the session in the
  Cookie header — at `notifications:watch`, every 5 minutes, and on a `records` or `notifications`
  signal for that company (`agent-push-channel.ts` `onNotifications`, wired in `main.ts`). IPC
  (`features/notifications/ipc.ts`): `notifications:watch` / `state` / `refresh` (read the company on screen again now and answer that look: `inbox.md` "A contact gone is no row at all") / `markRead` /
  `settings` / `setSetting`, event `notifications:changed` (the inbox's only: the task list does not listen).
  Signals come once per burst (`push-signal-fanout.ts`, ≤ 250 ms after the first). A `records`
  signal also sends `records:changed` (the task list re-reads, `tasks-ui.md`); so does the member's
  own AI writing a record in this app, which also asks this watcher again at once. When the
  watcher's own look (the 5-minute timer, a `notifications` signal alone) finds 「あなたの番」 changed,
  it tells the list (`onTurnChanged` → `records:changed`); never for the notices alone or the first
  look. `/records/my-turn` is read through the shared `MyTurnReads` (one request with the task list
  at the same moment; an answer that arrives after sign-out is discarded); the 「もう 1 回」 loop stays
  (`ipc-and-main-process.md` "Shared reads"). Sign-out and quit forget everything.
- **Mac notifications (E-27)** only for an approval request, an item new in 「あなたの番」, or a
  notice the server marks fresh (`desktop`, above) — `desktopNoticesOf` in
  `client/shared/notifications-app.ts`: a fresh notice is shown **also on the first look** (the
  server decides freshness: the app opened at 10:00 gets that morning's summary) and **once per
  PC** — the ids shown are kept in `<userData>/notices-shown.json` (`shown-store.ts`, ids only),
  so a restart does not greet twice; a new turn item whose record has a fresh `asked` notice is
  not notified again (one notification per request, the asker's words). Clicking the morning
  summary's notification focuses the window and sends `notifications:openTasks` (the renderer
  opens the inbox since I2 — the task list when there is none; `useOpenTasksRequest`; the channel's name stays,
  released apps read it), the others only focus. An app released before this
  drops a notice with `recordId` '' (its parser wants a record id), so it only sees the bell's
  unread number include it. Otherwise for turn items — a
  返事待ち task given back by the clock counts as new (`turnItemKey`: the server's `waitCameBack`; it was
  in the list while it waited), worded 「返事の見込みを過ぎました（あなたの番に戻りました）」 —
  computed from what the server answered (never from a signal), through the shell layer
  (`DesktopShell.notify`, Electron's `Notification` in `electron-adapter.ts`; a click focuses the
  main window). The first look at a company notifies no turn item; at most 3 per check. Words in
  `client/shared/notifications-app.ts` `desktopNoticeFor` (the record's title as the body).
- Renderer: `src/features/notifications/` holds the notices' port (`api.ts`) and `useNotices` (what main read
  for the company on screen); since I2 the **inbox** (`src/features/inbox`, "The inbox" below) is their only
  screen: the title bar's one ［受け箱］ replaced 「あなたの番 N」 and the bell ("The title bar's ［受け箱］" below).
  **Only this week's turn** (owner decision 2026-11-03): main reads the whole
  `/records/my-turn` (unchanged: a released app still counts it all) and keeps the items whose
  `turnTiming` is `now` (`thisWeeksTurn`, `client/shared/notifications-app.ts`, the company's today); the list's
  「今日」「このあと」 and the morning summary use the same rule. Since 2026-11-26 the inbox takes only the approvals and
  mail drafts of it (あなた待ち); tasks are the list's.
  「知らせの設定」 (one checkbox per kind, `NOTIFICATION_KIND_LABELS`; none for a kind of a feature
  that is off in 「使う機能」, `noticeKindsShown`, `records.md` "Features on and off"; none of the owner / admin-only kinds
  `job_proposal` / `job_paused` / `company_restored` / `browser_shape_changed` / `push_refused` unless the member is an owner / admin — `noticeKindsForRole`, the role read with the
  dialog through `api:getCompanies`, not known → not offered; switching one keeps it, `settingsAfterSwitch`) opens from the inbox's heading (`NoticeSettingsDialog`). Opening a row marks only its notices read.
- **Meetings** (owner decision 2026-11-26: the banner on やること is gone): the inbox takes `meetings` (the minutes
  feature's `useMinutesSlots` `inboxMeetings`, placed by AppShell; `inboxView`'s second argument) — every meeting of the
  arrivals (any department), and where the department shows no task list also a まとまり to choose and received minutes
  with the automatic runner's state (`meetingTurns` → `meetingNewsOfTurn`; merged by id, `mergeMeetingRows`), each row
  with its own buttons (`InboxItem.meetingId` → the feature's actions). Where each goes: "The inbox" below. A feature
  turned off writes none of its notices and hands no meeting (`records.md` "Features on and off"). Nothing is stored or
  sent for them but the minutes feature's closed list on this PC.
- Opening an item runs `record.open` (`commands.md`): the record's card in the editor area, the
  same as a search hit. The consultation a record belongs to opens from there once S12 links them.

## The inbox (受け箱; redesign of 2026-11-26, owner decisions in 「受け箱の作り直し_開発への依頼」 依頼1)
The inbox's places (`renderer-structure.md` "The frame"). **Two things only** (owner decisions 2026-11-26, which
replaced I1's ① 「the number = あなた待ち = this week's turn」 and ③ 「no 済んだ, a row leaves when opened」):

- **あなた待ち** (red; named by why it waits, never 「すぐ」「急ぎ」): what is stopped until the member acts — an unread stop
  notice the server has not settled (`STOP_NOTICES` by `STOP_LOOK`: `job_failed` red, `job_paused`, `ai_turn_stuck`,
  `job_expired`, `job_chain_stopped`, `delegate_stopped`, `company_restored`, `browser_shape_changed`, `push_refused` amber), an approval
  (pending, or sent back to its requester) and a mail draft to check (`waitingTurnRow`: only those types of the server's
  turn), a 「ブラウザ操作」 draft or a run due for its confirm, and a meeting this PC's AI stopped on (`stage: 'stopped'`).
  **It leaves only when done**: the turn no longer lists the record, the server settles the stop (`settled`, "Settled
  notices" above: then it is 新着 「片付きました」), or the member presses the stop's ［済んだ］ (marks it read). **Opening a stop
  never marks it read** (`InboxItem.stop`, `useInboxSlot` `openItem`; looking is not dealing with it). A stop the server can
  never settle stays until ［済んだ］ (owner 2026-11-26). Order: stopped → a run nobody knows the result of → approval → mail;
  then nearest due, newest.
- **新着** (blue): what the member has not looked at — every unread notice that is no row's news (any kind, also one this
  app does not know: 「お知らせ」), and a meeting's 「読み終わりました」 not yet looked at on this PC. **One thing is one row**:
  the notices about one record are one row (`record:<id>`, its newest unread notice the line; a recordless notice
  `notice:<id>`); a notice about a row of あなた待ち is that row's news (its dot), never a 新着 row. **Opening the row or
  ［確認した］ marks exactly its notices read** (`markNoticesRead`, both PCs agree) — the blue count goes down by exactly one;
  it grows only when a new notice (or a finished reading) comes. 「すべて確認した」 marks every 新着 row (`newsNoticeIds`,
  `newsMeetingIds`), never あなた待ち and never the server's 「すべて」. Pressing one of a row's own buttons (a meeting's
  ［AI に読ませる］…) marks its notices read too. Newest first.
- **「確認したもの」** (its own chip): what was looked at — read notices the server listed (its newest 50) and meetings looked at (finished and seen here, set aside by
  another attendee) — newest first, each with ［元に戻す］ where it offers one; unread notices past the server's list are one line
  there, 「ほかに未読 N 件（古いもの）」, never counted (they are older than every listed one).
- **Moving on without the member** (under 新着, no dot, never counted): a meeting the AI reads or will (`stage: 'reading'`),
  a meeting question only the member answers (`stage: 'ask'`, a department without the task list), a meeting still
  waiting to be read whose notice was already read, switched off or from before the first day (`arrived`: never hidden in
  確認したもの — it may run out, and a failed reading says so on its line), and approved
  browser plans waiting for their result.
- **Tasks are never rows or counts here** (decision ②/E4): the task list's 「今日」「このあと」「期限切れ」 hold them
  (`tasks-ui.md`); a task due today is not in the inbox. **案2** (owner decision 2026-11-28, 11番-1): beside あなた待ち's
  count, 「ほかに 今日が期限など N 件は『やること』で →」 (`data-inbox-elsewhere`, opens the task list) — N is
  `InboxView.counts.elsewhere`, this week's turn items that `waitingTurnRow` does not make a row: the complement of the red
  count over the same turn, in the same loop, so the red-count rule stays in one place and the two never disagree. Not
  shown at 0. The line at the bottom (「…受け箱では数えません。」) is gone (the difference is said once, here).
- **The first day** (decision Q4): `INBOX_NEWS_SINCE` (2026-11-26 00:00 Japan) — a notice (or a finished meeting) from before
  it starts in 「確認したもの」 (still unread on the server: opening it marks it read). **One fixed instant, nothing stored**:
  a 「first day of this PC」 marker would, on the member's second PC opened later, take notices that came after the first
  PC's first day; a fixed instant never takes a notice made after it, however often and wherever it runs. A release later
  than it shows those days as 新着 (the safe side); the constant is set to the release day just before shipping (owner
  2026-11-26). Stops have no cutoff. Only a preview on a fixed clock hands another (`useInboxSlot` `newsSince`,
  `AppShell` `inboxNewsSince`).
- **Meetings** (owner 2026-11-26: the banner above やること is gone): the minutes feature hands `MeetingNewsRow`s
  (`client/shared/notifications-app.ts`: `stage` arrived / reading / read / stopped / ask / skipped, `line`, `meetingAt`,
  `expiresSoon`, `seen`, their buttons; `minutes.md` "In the app"). One meeting is one row: its 「議事録が届きました」 notice is the
  row's news. An arrived (or skipped by another attendee) meeting with an unread notice is 新着, with ［AI に読ませる］［読まない］;
  reading it moves on uncounted (「AI が読んでいます…」); finished it is 新着 again until looked at on this PC
  (`onMeetingSeen`, the minutes feature's closed list); 「あと1日で読めなくなります」 on one still waiting from its second day.
  A notice kind 「読み終わりました」 does not exist on the server: none was added (the look is per PC, like the banner's ×).
- **「連絡」1枚** (UX stage 2 「5番」, `inbox.md` "One contact in the app"): the notices about a 来た連絡 and its 返事のお願い are
  one row `contact:<interaction id>` (source 「連絡」, the card's status as its badge) that opens the contact's card; never a
  row of the 返事のお願い alone once the contact is read (`GET …/inbox/items/:id/contact`, the only read the inbox adds: the
  records its newest notices name, ≤ 30). A contact whose reply is over with a やること left is in 「確認したもの」.
- **Visibility is the server's**: every row comes from `/records/my-turn`, `/me/notifications`, the arrivals and the plans,
  which already left out what the member cannot read (and the contacts, read the same way); the inbox never filters on the
  client instead. The one thing it hides on top (never instead): a notice about a contact the store learnt is `gone` after
  those notices were read — no row of any kind until main's read made after it (`notifications:refresh`) lists the id again
  (`inbox.md` "A contact gone is no row at all"). AppShell is keyed by company and `useNotices` drops another company's answer; a contact's read or press
  answered after a company change shows nothing (the company era). **Nothing is stored** (`inboxView` rebuilds every
  answer; no new server table; the contact IPC of `inbox.md` is the only addition).
- **The new inbox's 「決めること」** (design 「新しい受け箱 A と B」 第2版, being built behind a switch; until its screens ship
  this inbox is unchanged): the rule, the answer and the server's read are `decide-list.md`.
- **Nothing irreversible from a row**: `InboxAction` has no approve or send — ［承認する…］ / ［開く…］ open the approval card
  (`ApprovalCard`), ［確かめて送る…］ the mail draft card, a plan's ［承認する…］ / ［確かめる…］ its card, beside the list
  ("Working through the inbox" below).
  The type test in `model.test.ts` and the hook's exhaustive switch fail to compile when an action kind that approves,
  sends, runs or confirms is added. The one blue button of a row is what あなた待ち asks for; news only opens.
- **［元に戻す］** (`replied_done`, `mail_*`, `ai_changed`): on whatever row its notice lands, the newest such notice of a
  row; then 「「…」を元に戻しました。」 above the list until the panel closes or opens again.
- With records off the server still sends the company's own notices (`bellOnly`): they are rows too. The inbox stays reachable
  over a department not downloaded on this PC (`renderer-structure.md` "The frame"); opening a record from there
  switches to 全社 first.

### The title bar's ［受け箱］ (owner decision 2026-11-26, look 「2」; the rest of the bar: `renderer-structure.md` "The title bar")
- **One button** (`components/InboxButton.tsx`, the slot's `titleBarButton`): the tray icon, **a soft blue count = 新着**
  (`selected-bg` / `selected-text`, `data-inbox-news`) and **a soft red count = あなた待ち** (`danger-bg` / `danger-text`,
  `data-inbox-waiting`), each exactly as the list counts it (`InboxView.counts`; 99+; the only place the two counts show,
  the chips carry none: "Working through the inbox"); no word 「受け箱」, no solid pill, no dot; a
  count of 0 is not shown. Its name (aria-label and tooltip alike, `inboxButtonName`): 「受け箱：新着 N 件・あなた待ち N 件 (⌘J)」.
  Pressing it chooses 受け箱, as ⌘J does ("The inbox in the destination frame"). No button when there is no inbox.
- The morning summary's Mac notification and ⌘K 「受け箱」 open the inbox (`useOpenTasksRequest`, `AppDialogs`).
- 「知らせの設定」 is in the inbox's heading (a late answer never reopens it once closed).

### Working through the inbox (UX 点検 11, owner decisions 2026-11-28 「11番」, all as recommended)
The list the member goes through one row after another — the same promises as the やること list (`tasks-ui.md` "Working
through a list", list key `inbox`). Pure parts in `features/inbox/workModel.ts`; the slot (`useInboxSlot`) holds the look.
Never a row's own approve or send (unchanged): only the card's buttons act.

- **The chips switch, the title bar counts** (decision 7): ［あなた待ち］［新着］ carry no number (the title bar's ［受け箱］ has
  both, the one place they show; the destination frame's 受け箱 shows the same two since S2); 「確認したもの N」 keeps its own. Each
  section's heading keeps its count (under the kind chosen); あなた待ち's is red only under すべて (narrowed it is a part,
  never a second red count).
- **Kinds** (`INBOX_KINDS`, `kindOf`): すべて・止まった (a stop)・承認 (anything about an approval, a browser plan's included)・
  連絡・メール (a 連絡, a 来た連絡 / 返事のお願い before its contact was read, a mail to send)・知らせ (the rest), each with its count
  over the chip's sections, counted as the headings count (what moves on by itself and a 新着 kept in place are shown,
  never counted). **On one line** (decision 6): under 440 px (`KINDS_FIT_PX`, measured with `useIsNarrowerThan`)
  すべて and the first two stay and the rest are one 「その他」 select (`foldKinds`), which shows the kind chosen when it is
  among them. Another chip or kind is a new look.
- **A first day** (owner decision 2026-11-28, 20番-8): while the look has no row at all under すべて
  (`showsKindChips`, `workModel.ts`), the kind chips are hidden (a row of zeros says nothing) and, under 「新着」, one line
  says what comes here (`INBOX_PURPOSE`: 「ここには、あなたが動かすもの（承認・送る前の確認・止まった仕事）と、新しい知らせが届きます。」).
  A kind other than すべて keeps the chips, so the member can always go back. Tests: `src/features/inbox/workModel.test.ts`,
  `tests/ui/inbox.spec.ts` 「a first day…」 (`inbox-ui.html?empty=1`).
- **15 rows first** (decision 4, `INBOX_PAGE`): the first 15 rows across the sections in order (`paged`); reaching the end
  (`useWhenVisible`, an IntersectionObserver on a callback ref, no effect) or pressing 「続きを表示（あと N 件）」 draws 15 more.
  **The rows are what main already read**: going down asks the server nothing (`/records/my-turn` holds the turn's first
  200, `/me/notifications` the newest 50, as before; `inbox.spec.ts` counts the reads). 「左の『やること』で見てください」 is
  gone; past the turn's 200 a quiet line says some approvals or mail may not be shown yet (`turnNotListed`, no redirect).
- **新着 opened stays in place** (decision 3, `withLingering`): opening a row (a click, Enter, ↑ ↓) marks exactly its
  notices read as before — the blue count goes down by one — and the row stays where it was in 新着, without its dot or
  ［確認した］ and not counted (`InboxItem.seenHere`), until the chip or the kind changes or the panel opens again; then it is
  in 確認したもの. ［確認した］ on a row still takes it away at once. A kept row that became あなた待ち is that row only. The
  inbox keeps only the keys: a kept row is drawn from the server's row of now (`view.seen`), so one the server no longer
  lists (gone, or no longer the member's to read) is not shown.
- **Replies** (decision 2): a reply that came to a contact is 新着 (its `reply_arrived` notice), never あなた待ち; a contact that
  only waits for a reply has no unread notice and is no 新着 row (where 返事待ち lives — the 「連絡」 destination — is stage 5).
- **Beside the list** (`besideCardOf`): an approval, a mail draft, a browser plan or a 連絡 opens its card **beside the
  list inside the panel** (`region` named 「承認のお願い」 / 「送るメールの下書き」 / 「承認のお願い（ブラウザ操作）」 / 「連絡」, one line
  of why the card comes first), with `WorkThroughBar` (「3 / 9」, ［前の件］［次の件］, ［閉じる］); the list narrows to two
  fifths. A record, the task list or 定期の仕事 open where they live, as before (the middle's preview tab, the settings).
  `InboxCardDialog` is gone.
- **Keys** (`useWorkThrough`, commands `list.*` with target `inbox`): ↓ / j and ↑ / k open the next / previous row (a card
  beside, a record in the middle — and a 新着 row opened this way is read and kept in place), Enter moves into the card,
  Esc back to its row; never from a field, a menu or a dialog.
- **The next one after a press** (common decision): a card's own press that finished it there hands the inbox `onDone`
  (`ApprovalCard`: approved, sent back, withdrawn, 「同じ」 — only when the request's state says so, `DONE_STATE`: an approve
  answered `failed` or `stale` stays on its card; `MailDraftCard` / `PreparedMailCard`: sent with a known result,
  thrown away — also the draft opened from a 連絡's card, which stands for the contact's row (`Beside.rowKey` kept); `BrowserPlanCard`: cancelled, or 済んでいた / されていなかった — **not** after ［任せる］, whose result is read on
  the card first; `ContactCard` `onFinished`: a finish written). The next row takes its place (`work.ended`; the last
  one → the card goes) and the list says 「『…』を片づけました。次の件です」; ［取り消す］ only where the press can be taken back (a
  contact's finish, at the versions it answered); approvals and sends cannot. A send whose result nobody knows stays.
  A press answered after the member opened another card changes nothing on screen (that card stays); neither does one
  answered after the card was closed (［閉じる］, its tab closed: no card reopens;
  `frame-parity.spec.ts`). When the list was
  read again first and the finished row is already gone, the row now in its place comes next (`Beside.at`, the same line).
  The contact's undo from the list: not reached → its words and ［取り消す］ again (`WorkUndoAnswer` `{ again }`); whether
  Gmail keeps the mail not known → no Gmail line, never 「元に戻せませんでした」.
- **Another company**: AppShell is keyed by company (the look starts again), every list's order, place and line are
  forgotten (`forgetAllWork`) and the inbox's ［取り消す］ and a contact's press are bound to the company era — answered after
  the switch they change nothing on screen. **Every card beside the list reaches the list through one entry**
  (`besideDone.ts`: `openBeside` stamps the era the card was opened in — `Beside.era`, no card without one —, and
  `finishBeside` is the `onDone` of an approval, a mail draft, a browser plan and a 連絡 alike): a press answered in
  another era moves no row and says no 「『…』を片づけました」 — the old screen's callback once put company A's 件名 on
  company B's list (Codex review of UX stage 2). A new kind of card gets the same `onDone`. Test: `besideDone.test.ts`;
  through the real approval card, `tests/ui/inbox.spec.ts` 「an approval answered after the company changed…」
  (`inbox-ui.html` `window.__acbInbox.leaveCompany()`).
- **Not here yet (stage 5, 案4's skeleton)**: folding the consultation list when a card opens beside (decision 5), the
  「連絡」 destination's own tabs ［あなたの番］［返事待ち］［送ったもの］［すべて］ (S2 shows it as the inbox narrowed to 連絡・メール),
  案B (the card large with 前へ・次へ) on a narrow window.

### The inbox in the destination frame (UX stage 5 S2, owner decisions 2026-11-28 「21・22番」 3 and 11, plan decisions 3 and 6)
In the destination frame
(`renderer-structure.md` "The frame") the same slot (`useInboxSlot`, input `destinations`) hands:

- **Two places** declared by the inbox feature (`features/inbox/destinations.ts`; 「連絡」 is no feature of its own): 受け箱
  — the whole list, with the title bar's two counts under its name (`InboxCounts`, the same component as ［受け箱］) — and
  連絡 — the same list narrowed to 連絡・メール (`lookKind`; the kind chips are not drawn there; the 「連絡・メール」 chip stays
  in 受け箱), **no count** (plan decision 3). One look behind both (the chips, the opened 新着 kept in place); 受け箱 ⇄ 連絡
  is another look like another kind. Only the chosen place draws its list, so one list publishes the order ↑ ↓ go over.
  The title bar's ［受け箱］ (pressed while 受け箱 is chosen), ⌘J, ⌘K 「受け箱」 and the morning's Mac notification choose
  受け箱 (plan decision 6).
- **A row's card is the middle's one screen tab** `acb-view:inbox` (named by the card's kind, 「承認のお願い」…; never kept
  across a restart, `files-and-editor.md` "Screen tabs"), with the same `WorkThroughBar` and the same `finishBeside`: the
  next row's card takes the same tab, ［前の件］［次の件］, the notice and ［取り消す］. **［閉じる］ and Esc close
  that tab** (decision 11; `useWorkThrough` `onBack`; the bar says 「Esc で閉じる」). The card shows only while that tab is open: its ×, 「タブを片づける」 or anything else that closes it puts the card
  away; its row is then no longer the one shown, so Enter on it opens the card again and a press answered after the tab
  closed opens no next card (Codex review of S2). **Open is not shown**: a press answered while the card's tab is open but
  the member selected another tab (`cardTab.shown` false; `BesideDoneDeps.away`) moves nothing — no next card, the tab
  neither selected nor closed, the finished card stays in it — and the list says 「「…」を片づけました。次の件は一覧から開けます」
  (`awayWords`; ［取り消す］ where the press can be taken back; Codex review of stage 5). A row that opens elsewhere (a record) closes the card's tab. (The department tab and its
  not-downloaded prompt are gone since 2026-12-12: the card and the places are always usable.)
- **The card's tab gone, any way, leaves ← → too**: its ×, ［閉じる］, Esc, 「タブを片づける」 and the last card finished all close it through `useEditorTabs` (`closeFile` / `closeTabs`), whose `onClosed` hands AppShell the keys and the
  tab shown instead (`shownAfterClosingOne` / `shownAfterClosing`, the same rule the tabs use); AppShell forgets the card's
  tab there, in one place (`usePlaceHistory` `forget`, `places.ts` `forgetPlace`), and the tab shown instead becomes the
  place shown. ［←］ never brings back an empty card tab, (Codex reviews
  of stage 5). Another company starts a new history anyway.
- **The list column** (staging check of v0.2.0): both places declare `listMin` 400 px (`renderer-structure.md` "The
  frame"), so the list is drawn that wide whenever the window has room. A row adapts to a narrower column: its mark, icon
  and words keep `basis-56` and its buttons go under them (right-aligned, wrapping) instead of squeezing the words. The kind chips stay on one line (decision 6), and in a column
  narrower than the folded chips that line scrolls on its own. Test: `tests/ui/narrow-columns.spec.ts`.
- 「返事が来ました」 (`reply_arrived`) never enters あなた待ち, whatever the frame (`model.test.ts`).
- Tests: `tests/ui/frame-parity.spec.ts` (a row opens its card as a tab, ［閉じる］ and Esc, working through to the
  next card; the places, counts and 連絡's narrowing, the title bar and ⌘J; not restored, ← not bringing it back, a late answer
  while another tab is selected — `skill-layout-ui.html?inbox=work|1`), `src/features/editor/places.test.ts`, `src/features/inbox/model.test.ts`
  (「返事が来ました」 never あなた待ち) — mutation-checked.
- Tests: `src/features/inbox/besideDone.test.ts` (a card of the company left behind finished late changes nothing, every
  kind; in its own era the next row comes), `src/features/inbox/workModel.test.ts` (案2's complement, replies 新着, kept in place and not counted, never twice,
  kinds and counts, 15 and the next page, 「その他」, which rows open beside), `src/shared/lib/workThrough.test.ts` (an undo's own
  words), `tests/ui/inbox.spec.ts` (countless chips, the card beside, the next one after 承認 without ［取り消す］, the keys, 15
  rows and the rest with no read, kinds and 「その他」 at 360 px, 案2's line), `tests/ui/contact-card.spec.ts` (the next one
  after ［返した］, the list's ［取り消す］ with the Gmail line, refused undo), `tests/ui/title-bar-notices.spec.ts` (kept in
  place) — mutation-checked.


- Tests: `src/features/inbox/model.test.ts` (the red count holds only stops, approvals and mail — never a task due today, a
  resting turn item or a notice that only tells; opening one 新着 row lowers the count by one and only a new notice raises it;
  「すべて確認した」 never reaches あなた待ち; a stop is not done by being opened, settled it is 新着; one meeting one row; reading
  uncounted, finished 新着 until seen; the first day: before it 確認したもの, after it never taken however often it runs;
  no approving action; unknown kinds kept; unread past the list told, not counted; the plans), `src/features/minutes/model.test.ts`
  (a meeting's row, 「あと1日で読めなくなります」, one row per meeting), `tests/ui/title-bar-notices.spec.ts` (the two counts and the
  name, a task never counted, opening / ［確認した］ / 「すべて確認した」, a stop only by ［済んだ］ or settled, meetings, every
  ［元に戻す］, 確認したもの, 「知らせの設定」 by feature), `tests/ui/inbox.spec.ts` (order, approvals only through their card, a
  request approved elsewhere leaves, the bulk never reaches あなた待ち, offline, the plans), `tests/ui/meetings.spec.ts` (the
  meetings' rows), `skill-layout-state.spec.ts` (the button and ⌘J one panel, ⌘K, the Mac notification),
  `status-colours.spec.ts` (the two counts' tokens, the rows' dots `unread`) — mutation-checked.

## The new 受け箱 (owner-approved 2026-12-02: 「新しい受け箱 A と B の設計」, demo 第3.1版; app slices 4–5)

**Behind one switch, beside today's screens.** `client/src/features/decide/` — reached only through its slot
`hooks/useDecideSlot.tsx` (`APP_SHELL_SLOTS`), and **only `src/app/` imports it** (`architecture-boundaries.test.ts` 「only
src/app/ imports the new 受け箱…」): it uses today's parts as AppShell hands them in, none of them knows it, so it comes off in
one piece.

- **The switch** (`newInboxSwitch.ts`): per company, **on this PC only** (localStorage `newInbox:<company id>`: `off` = the
  member chose 使わない; nothing saved, anything else or unreadable storage = on — **on by default**, owner 2026-12-04; a 使わない
  saved before that was a removed key, so it reads as on again), one item in あなたの丸 → 「表示・言語」 「新しい受け箱 使う／使わない」,
  Off: today's screens exactly. Nothing goes to the server. **A member who turned やること off (「使う記録」) always has the new
  受け箱** (`useDecideSlot` `tasksOff`, 12/11: no way back then): the menu item goes, and 決めること asks `?include=handed`, its
  頼まれごと rows saying 「頼まれています」 and their 期限 (`tasks-ui.md` "Each member's 「使う記録」 on the screen").
- **On** = the switch and a server that has 決めること for the member (`DecideSlot.on`). Then 受け箱's
  place (its mark: 決めること's count) draws `components/DecideInbox.tsx`, two tabs:
  - **「決めること」**: the server's `GET /me/decide` (`decide-list.md`), one line a row — the kind's icon (⑦ stopped: red),
    the record's title, what to decide (`decideLine`: 承認のお願いです・差し戻されました・返事が要ります・仕分けできませんでした・部署あての
    連絡です・引き受けるか決めてください・確かめてください・議事録の宿題の案があります・案ができました・あなたの番に戻ってきました・止まりました,
    「〇〇さんの代わり」), a small 「やること」 on ⑦, the time — in the server's order. **A row opens the card today's screens
    open** (`decideOpenOf`): an approval → `card.open` approval (the inbox's card tab), a 返事が要る with the server's
    `contactId` or a 来た連絡 → `card.open` contact (「連絡」1枚), anything else → the record's card in the middle (TaskCard /
    RecordCard). Nothing is decided from a row. ↑ ↓ over the rows (`useWorkThrough`, list key `decide`). Nothing left:
    「決めることはありません」; more than the server's 200: one line with the total. **No 「見た。あとでやる」 and no 「あとで」 yet**
    (the server's table comes later). **「AI が済ませたもの」 is at its bottom** (what the AI or intake closed without asking:
    `decide-list.md` "What the AI dealt with by itself", below). What the member set aside themselves (`drop`) has no list in
    the app: its words say 「やることから外しました」 and offer ［取り消す］, never a list (`SET_ASIDE_WORDS`, `thing-words.ts`).
  - **「お知らせ」**: today's 受け箱 (`useInboxSlot`'s place, handed in by AppShell, its input `asNotices`: 新着, 確認したもの,
    meetings, drafts, browser plans, their cards and keys), a dot on the tab (memo 60, below; Codex review 2 #10: nothing today's 受け箱
    shows is lost by the switch, but the due coming up — below). **One plain list** (owner FB 2026-12-02 「入れ子で散らかって見える」): no heading of its own,
    only ［新着］［確認したもの N］ (+ 知らせの設定) — no ［あなた待ち］ chip, no kind chips, no あなた待ち heading
    and no 案2 line (やること is in the strip). What still waits here and 決めること does not show (a stop with its ［済んだ］, a mail
    or browser plan to check, a meeting stopped) is not lost: it heads 新着's rows with its badge (`InboxList` `plain`; a look
    chosen as あなた待ち under 連絡 shows 新着 here). 連絡 keeps today's look. **とまり's area once above
    both tabs**: what today's 受け箱 draws at its top (気づき, 「とまりに話しかける」, 頼んだこと — the inbox slot's `top`) is handed
    out apart (`InboxPlace.top` → `TodayPlace.top`) and drawn by `DecideInbox` under the tab bar (`data-decide-top`, scrolling on
    its own past 45 % of the column so the tab's list keeps the rest), one mounted part whichever tab is chosen; the inbox does
    not draw it inside then. Fallback (an older server, records off, the switch off): today's 受け箱 whole, とまり inside — **without what 決めること shows** (owner: one thing in one place): `decideRecordIds` (each item's
    record and its `contactId`) goes to the inbox slot as `shownElsewhere`, and `inboxView` leaves out a `record:<id>` or
    `contact:<id>` row of them, rows and counts alike (so 「すべて確認した」 marks only what is shown there). No answer to show
    (a fallback, a refusal, nothing read yet): nothing is left out. 連絡 (the same list narrowed) leaves them out too. Left out of
    the rows only: opening an item from 決めること still reads its notices here (`card.open` looks in every row; a record's card
    asks `InboxSlot.seeRecord`, a stop's notices excepted), so they never come back as 新着 later (Codex review).
  - **「お知らせ」 = a stream of what happened** (owner decisions 2026-12-02, memo 58–60; Linear / Asana style, the name stays
    受け箱): `inboxView(…, asNotices)` (the switch on, either place) leaves out `NOTICES_HIDDEN_KINDS` — `due_tomorrow` and
    `morning_summary` (やること's 今日 / このあと already holds the dues); `from_message`, `acceptance_waiting` and every other kind
    stay. A notice the server **settled** ("Settled notices", since memo 59 also a due of something finished) counts as looked
    at — it leaves 新着 (a stop あなた待ち) by itself for 確認したもの, and is not marked read. **One line a row** (`NoticeLine`:
    the dot, the icon, title, what happened, the time; the line's words in its tooltip): pressing it opens its home as before
    (`InboxAction`: the record's card, the approval / 連絡 / mail / plan card, 定期の仕事; `acceptance_waiting` / `overdue` open
    the record, whose card has the nudge). Nothing to act on beside it but what exists nowhere else: a stop's ［済んだ］ and
    ［元に戻す］ — no ［確認した］, no open button, no meeting buttons (the meeting's card has them). **Shown is seen**: a 新着 row
    that comes on screen (`useWhenVisible`) while 「お知らせ」 is drawn is read on the server like opening it, and stays in its
    place with its dot until the next look (`freshHere`, `withLingering`; another chip, 受け箱 left or the tab chosen again).
    A stop is never seen by being shown. **No 「すべて確認した」** (nothing is left to clear by hand); 確認したもの stays as history.
    Today's 受け箱 (the switch off, an older server) is unchanged: the due shown, 「片付きました」 as news,
    ［確認した］ and 「すべて確認した」.
  - **One count** (memo 60): the title bar's ［受け箱］ shows 決めること's total (`DecideSlot.count` → the inbox slot's
    `decideCount`; `data-inbox-decide`, name 「受け箱：決めること N 件 (⌘J)」) — the same number as the strip's 受け箱 and the
    決めること tab. 「お知らせ」 carries no number, only a dot (`NoticesDot`, `data-testid="notices-dot"`) while something there is
    新着 or still waits. Off / fallback: today's two counts.
- **Main** (`client/electron/features/inbox/decide-watch.ts`, `decide-ipc.ts`; the role reader `electron/services/decide-reads.ts`
  over the shared `InFlightReads`, key `decide`): **no clock of its own** — read on the title bar's watcher's moments
  (`NotificationsWatcherDeps.onLook`: its first look, the 5-minute check, a push signal, the member's own write) and only
  for the company the window watches with the switch on (`inbox:decideWatch(companyId | null)`); additive IPC
  `inbox:decideWatch`, `inbox:decide` (→ `DecideState`, `client/shared/decide-inbox.ts`) and the event `inbox:decideChanged`.
  Another company, the switch off or a sign-out forgets what was read, and an answer asked before is dropped (an era; the
  shared read's `discarded` for a session change). Reads of one company run one after another (`again`).
- **What an answer means** (`nextDecideState`, Codex review 2 #8): 200 → `ready` (this PC's time it came = 「最後に確かめた時刻」;
  `available: false` → `off`); 404 `NOT_FOUND` (the server's answer for a path it does not have: **an older server**) →
  `unsupported`; 404 `RECORDS_DISABLED` → `off`; both **fall back to today's 受け箱 and やること without a word**. 401, 403, any
  other 404 (not a member) → `denied`: nothing of the last answer is kept, 「この会社の決めることを読めませんでした。」. No answer, 5xx,
  another status or a body that is no answer → **what was shown stays** (`failed`), with 「サーバーとつながっていません。HH:MM
  に確かめたときのものです。」; before any answer 「まだ読めていません…」. A failure never switches screens. Items are read strictly
  (`decideAnswerOf`): a kind or come-back this app does not know, a malformed id, a key that is not `record:<its id>` is
  dropped; a `contactId` is used only when well formed.
- **「AI が済ませたもの」** at the bottom of 決めること (the member's own messages the AI closed without asking, 「やることに戻す」):
  `decide-list.md` "What the AI dealt with by itself"; IPC `inbox:decideAiDone`, read again on each `inbox:decideChanged`.
- **やること while on**: `tasks-ui.md` "The list with the new 受け箱"; ⑦'s marks from the same answer by record id
  (`rowMarksOf`), never from a field of the record.
- **How to take it out**: the switch off is today's screens. To remove it: `src/features/decide/`, `client/shared/decide-inbox.ts`,
  the slot's lines in AppShell / TitleBar, `TaskListPanel`'s `newInbox` and `TaskRow`'s `line` with `turnSectionsForNewInbox`,
  the three channels (contract, preload, `decide-ipc.ts`, `decide-watch.ts`, `services/decide-reads.ts`, main.ts's lines,
  the watcher's `onLook`), regenerate `ipc-inventory.txt`, the tests below.
- Tests: `src/features/decide/newInboxSwitch.test.ts`, the boundary test above, `client/tests/decide-inbox.test.ts` (an older
  server and records off fall back, a failure never does; a refusal keeps nothing; off line keeps the rows with their time;
  ⑦'s marks by record id only; unknown kinds dropped; where a row opens; what お知らせ leaves out, nothing on a fallback),
  `src/features/inbox/model.test.ts` 「what 決めること shows is left out of today's 受け箱…」 (mutation-checked), `client/tests/decide-watch.test.ts` (nothing asked
  with the switch off; the watcher's moments read it for that company only; another company / sign-out: a late answer shown
  and told to nobody — mutation-checked), `tests/ui/decide-inbox.spec.ts` (`skill-layout-ui.html?frame=destinations&inbox=1&decide=…`:
  the tabs, an approval's card, お知らせ without the approval 決めること shows (an older server: with it), a record opened from 決めること reads its notices (`decide=notice`), ⑦'s mark on やること, the switch off in the menu, an older server,
  nothing to decide, off line; とまり once above both tabs and kept mounted across them; お知らせ one plain list with a stop
  決めること does not show still reachable (`stop=1`); an older server or the switch off keep today's heading, あなた待ち, kinds
  and とまり inside; one count on the title bar, the strip and the tab, a dot on お知らせ; shown is seen without a press;
  お知らせ one line a row, no due coming up, a settled notice gone by itself, a row opening its record (`more=1`), the switch
  off showing the due — mutation-checked), `src/features/inbox/model.test.ts` 「the new 受け箱's お知らせ (asNotices)…」 and
  「as お知らせ, a notice the server settled…」.

## 気づき, the watch (orchestrator design 2026-11-28; stage 0 PR 0-2: server only, no screen yet)

知らせ say what happened and are gone once read; 「あなたの番」 lists what waits. 気づき says, with its evidence, what
has **stopped** among what the member reads — a reply the clock gave back that stayed untouched, a nudge draft
left unsent, what they asked someone else that is not accepted or is overdue — and can be put off (後回し) or
put away (要らない). The rules (which records, which thresholds, the key, the review) are `shared/core/insights.ts`
(`shared-core.md`); the words `insight-words.ts`.

- **Built on every read, never stored** (`services/insights.ts`): `GET /api/companies/:id/me/insights` (session only;
  contract `shared/types/insights.ts` `InsightsAnswer`) reads the member's records through **their own
  `recordReader`** — the clock's given-back turns where they are `assignee` (`WAIT_OVER` types in their person / AI
  turn states) and the open `task`s where they are `requested_by` —, each record's ledger, the drafts it links
  (`prepared`, only those the member reads), and the member's own notices; then `findInsights` and
  `reviewDecision`, then the words with the record's title and the asked person's name (`peopleNames`: members of
  this company only). Owner-only, members-only, private-folder and read-restricted records the member does not
  read are not looked at at all (no item, no count, no word); a type whose feature is off (「見るだけ」) neither.
  At most `recordsPerRead` (500) records a read; more — or a candidate scan (5000 rows) filled before the reader
  filtered it — → `coverage: ['record_cap']` (never how many). A rule failing on a record → `partial` and one
  `[insights]` warning with the company and member ids only.
- **The kinds' table** (`INSIGHT_KIND_TABLE`, `shared/core/insights.ts`): a kind is one row (what it reads, its unit,
  default threshold, bounds, on by default) plus its detector (`DETECTORS`, one per thing read) and its words
  (`insightWords`, `INSIGHT_KIND_NAMES`); the server has one reader per thing read (`READERS`), each through the member's
  `visible` (their `recordReader` and the 見るだけ check), and only the readers of kinds on run (`insightReadsOn`). **The
  kinds of 2026-12-15, each off until the member turns it on** (their tuning; the types and states one copy,
  `INSIGHT_READ_STATES`, the origin names `INSIGHT_ORIGINS`): `approval_waiting` — a pending 承認のお願い whose `next_actor` (else, none set, `assignee`: the server reads both the same way) is the member, asked
  by someone else, waiting N working hours (4) since it entered `pending`; `message_unanswered` — a 返事のお願い in `open` /
  `preparing` assigned to the member, with an `interaction` origin the member reads, never once 返事待ち, never replied in
  the thread (the inbox's `member_replied`, even when the AI handed it back) and not given back by the clock (that is
  `reply_overdue`), N business days (2) since it was made; `meeting_task_untouched` — a `task` in `todo` /
  `awaiting_acceptance` assigned to the member with a `meeting` origin **the member reads** (a meeting they do not read
  never makes a task "from a meeting"), never started (no entry ever took it to another state: a wait given back is
  touched), no entry for N business days (3); `bundle_stalled` — an open record of any type implementing `bundle` whose
  `owner` is the member, not of a replaced connection (`oldConnectionRecordIds`), no entry for N days (14). An absent
  approver's delegate is not raised (decided: the absence notices and 決めること tell them). The origins reach the rules as link
  names only (`InsightRecord.origins`), and only for a target the member reads; the bundle flag from the type in force.
  Material: the entry's version the wait began at (approval, reply) or the last entry (task, まとまり) — a move is a new
  insight. Tests: `server/tests/unit/insights-kinds.test.ts` (each off by default, its threshold, owner-only / members-only /
  private-folder records and an unreadable meeting give no item and no count, a key of one is a missing one; the rules
  alone; the inventory `PERMISSION_TESTS`: every kind names its permission test — mutation-checked).
  The member's reply sent straight from Gmail or Slack ends the 返事のお願い when the inbox sees it (`inbox.md` "Was it
  answered", 2026-12-16): closed, so `message_unanswered` (which reads only `REPLY_OWED_STATES`) no longer finds it.
  A reply ACB cannot see (the phone, a Slack channel message outside the thread) still needs 「もう返した」.
- **A GET writes nothing** (coordinator review of #987: another site can make a browser send a GET with the
  SameSite=Lax session cookie): the watch writes nothing on `GET /me/insights` — not the marks, not the reviews, not
  the 90-day forgetting (the app-wide `client_activity` middleware still notes the app's build on every API request,
  as for any GET: `server.md`). What a review would add now stays in `pending` and `review.due` says one is due.
  **The review (見直し) is `POST /me/insights-review`** (session only; same checks; no body): when one is due
  (working hours, not absent, 30 minutes since the last) it puts the new ones at the head (≤ 3, the member's `freshPerDay` new a
  day — default 9), counts the review and the day's Mac notification (the member's `desktopPerDay`, default 2: "The Mac
  notification" below), then forgets marks past 90 days, and answers as
  GET plus `review.fresh` / `review.desktop`. Compare-and-set on `last_review_at`: pressed twice, or by two PCs,
  within one window it counts once and writes nothing more. A cross-site POST arrives without the Lax cookie
  (401); the server has no separate CSRF / Origin check for POSTs (CORS + SameSite=Lax is the boundary today).
- **Read only toward everything else**: the service writes only the insight tables; no record, notice, mail or
  approval changes, whatever is read or pressed (test 「read only」 snapshots every other table).
- **The member's switch 「気づき」** (`insights`, `shared/core/work-switches.ts`): `MEMBER_ONLY_POLICY` (always allowed,
  **off until the member turns it on**; no company or admin setting reaches it; `PUT /me/work-switches { switch:
  'insights', on }`, answered as the optional `insights` of `GET`). Off → `available: false`, nothing read, nothing
  written; the writes answer 409 `INSIGHTS_OFF`. The app offers it in 設定 → AI に任せること as 「気づきを出す」 (stage 1 PR 1-4,
  `MySwitchesSection`, words `INSIGHTS_SWITCH_TEXT` in `client/shared/insights.ts`; shown only when the server answers it;
  `tests/ui/my-switches.spec.ts`), and the manual explains it in chapter 25 「気づき」.
  The company's own 「使う機能」 line (design D13) comes later.
- **Tables** (`db/schema/insights.ts`, behind the handle's `insights`, `ports/insights.ts`; no text, title or name):
  `insight_marks (company_id, user_id, insight_key)` — kind, state `surfaced` / `snoozed` / `dismissed` / `acted`,
  surfaced count, first / last surfaced, snooze end, acted time and action code, dismiss reason code, updated; a
  muted kind is the row `mute:<kind>` (state `dismissed`). Marks not changed for `markKeepDays` (90) are forgotten
  by a review; **mute rows are kept** until turned off. `insight_surfaces (company_id, user_id)` — the last review
  (compare-and-set: two PCs reading at once make one review), the company day, reviews and Mac notifications that
  day. A member leaving the company loses both (`removeMember`).
- **The admin's figures** (「気づきの数」, stage 0 PR 0-3, design §8 / D9 「種類ごとの合計だけ」):
  `insight_daily_counts (company_id, day, kind, event)` — event `surfaced` / `acted` / `snoozed` / `dismissed` / `checked`
  (確認した; the CHECK widened once by `migrateInsightCheckedEvent`, a rebuild keeping every row, idempotent; the answer's
  `checked` is present only when it has a figure, the admin's column 「確認した」),
  `count`, `members` — has **no user column**. Counted only inside the writes' own transactions (never by a GET): a
  review that happened adds its fresh keys per kind to `surfaced`; a press counts only as an answer to an insight put
  at the head (acted: its first press on a mark that was put at the head; 後回し / 要らない: from `surfaced` or
  `acted`, once per time at the head), so a retry, the same press again, toggling 後回し ⇄ 要らない, a made-up key
  never shown or a refused press counts nothing. `members` counts each member once per day, kind and event through
  `insight_daily_members (company_id, day, kind, event, user_id)`, read by no API and pruned to the last two days as
  counting goes on (a member leaving keeps theirs until then, so leaving and coming back the same day is not a second
  member). `GET /api/companies/:id/insight-counts` (owner / admin, else 403; `InsightCountsAnswer`) answers the last
  28 company days **that are over** (yesterday back: today's figures, watched as they move, would show who pressed);
  **each figure on its own needs 5 members** (`fromEnoughMembers`, `SMALL_GROUP_FLOOR` in `shared/core/small-group-floor.ts`, k = 5, the one copy shared with とまりの数), else it is `null` — alike for
  none and for 1–4 (the page says 「5人未満」) —, and a day and kind with no figure from 5 members is left out
  entirely; never who or how many members. Known limit of k: when all five did the same (`surfaced 5`, `dismissed
  5`), it says that all of them did. The members' own switches do not change who may read it. The company time
  zone is the fixed default (`composition.ts`): a per-company zone would let a closed day open again — decide then.
  Admin console: 詳しい設定 › 会社の情報 › 「気づきの数」 (`advanced/info/insights`, kind names
  `INSIGHT_KIND_NAMES`, the rule said on the page). The design's `ignored` / `desktop` / `desktop_opened` figures
  come later as more events.
- **The writes** (session only; check order key → body → switch → the record):
  `POST /me/insights/:key/snooze { until: 'tomorrow' | 'next_week' }` (until 09:00 of the next business day / next
  Monday, `snoozeUntil`), `…/dismiss { reason?: 'done_already' | 'waiting_on_purpose' | 'not_mine' }`, `…/acted {
  action }` (`INSIGHT_ACTED_ACTIONS`: what opens something — never an approve, send or complete; counted only, the
  first press kept; it never undoes a 後回し or 要らない pressed meanwhile), `…/checked` (no body or `{}`; anything else 400
  `BAD_INSIGHT_CHECKED`) — **確認した** (owner decision 2026-12-15): seen and handled, put away exactly as 要らない (state
  `dismissed`, so `reviewDecision`'s one rule hides it until its material changes) with the reason code
  `INSIGHT_CHECKED_REASON` (`checked`, which `…/dismiss` never takes), asking no reason and counted as its own event
  `checked`, never as 要らない (not negative feedback); `POST /me/insights-mute { kind, on }` (`insights-review` and `insights-mute` have their own
  segments: a static one beside `:key` would break the router, `server.md`). A key must parse (`parseInsightKey`: kind, record id, material — ids and digits
  only) else 400 `BAD_INSIGHT_KEY`; it is accepted only for a record the member reads now — another company's,
  someone's owner-only record and a missing one get one 404 `INSIGHT_NOT_FOUND`. A 「見るだけ」 type's record is not
  found either. At most `MARKS_PER_MEMBER` (2000) marks a member: a new key past it → 409 `INSIGHT_MARKS_FULL`.
  The same press twice writes the same. Bodies are closed lists (400 with plain Japanese, nothing written). A record token or run token is no
  session (401): no AI marks or reads them.
- Tests: `server/tests/unit/insights-service.test.ts` (the switch off by default and off = nothing; owner-only,
  members-only and private-folder records never there, also for their 頼んだ人, the drafts too; another company;
  another member's marks; 要らない, 後回し, mute, acted, the review and its compare-and-set, absent today; the cap;
  GET changes no table at all; the review POST idempotent within its window;
  malformed input; read only; leaving; the admin's figures: owner / admin only, nothing below 5 members (one member,
  four members, each figure on its own), totals only, days that are over, this company's only, each press and review
  counted once (retry, toggling, made-up keys), the 2-day members rows, leaving and coming back —
  each guard mutation-checked), `tests/unit/insights.test.ts` (the rules), `admin/tests/insight-counts.test.tsx`,
  permission matrix rows + `CROSS` (a key naming another company's record).

## とまりの数 (the とまり entrance design 2026-11-30 §8-3, piece T16: server only; the app's counting and sending is T12)

How とまり is used, for the owner and admins: **per-metric day totals only**, never one member's number, never text.

- **Codes** (`shared/core/tomari-counts.ts`, `TOMARI_COUNT_METRICS`): a closed, additive list (a code is stored data:
  never renamed or given another meaning; a new measure is a new code) — 話しかけた回数 and how each ended, the first
  answer's time in buckets, where requests went, 「あなたの番」 to acting in buckets, 「あれ」, まとめ直し, メモ, 30分,
  レビューの終わり, 昨日から, ほかの相談とのやりとり, cards, 「忘れて」, AI の量 (`ai_tokens_k`). `reported` is the server's
  own: members who sent a report that day.
- **The report** `POST /api/companies/:id/me/tomari-counts { day, counts }` (session only, the member's own; contract
  `shared/types/tomari-counts.ts`): one finished company day per report, `counts` a map of codes to whole numbers.
  Strict (`parseTomariCountReport`): any other key, a string / fraction / negative count, a key that is not
  code-shaped (`^[a-z][a-z0-9_]{0,47}$`, so no sentence rides in a key), more than 200 keys, a count over
  `TOMARI_COUNT_MAX` (10,000; `ai_tokens_k` 1,000,000) → 400 `BAD_TOMARI_COUNTS`, nothing written. A code-shaped one
  this build does not know is dropped (a newer app may send more). Check order body → switch → day. While the
  member's 「気づき」 is off → 409 `TOMARI_COUNTS_NOT_TAKEN` (「とまりの数は、「気づきを出す」がオンの人からだけ受け取ります。」: the
  report's own condition — とまり itself is shown by the member's 「とまりを使う」 on their PC, which the server cannot see, so
  the words never say とまり is off; audit 12-17 M06). The day must be in `tomariReportDays` —
  yesterday back `TOMARI_REPORT_LATE_DAYS` (3) company days (a PC closed over a weekend still sends Friday's) — else
  409 `TOMARI_COUNT_DAY_CLOSED` (today, the future, older). **One report per member and day**: the first is taken
  (`counted: true`), a retry or a second PC adds nothing (`counted: false`). **An owner's or admin's report adds
  nothing** (`counted: false`, nothing written): whoever reads the figures could otherwise subtract their own numbers.
- **Tables** (`server/src/db/schema/tomari.ts`, handle `tomariCounts`, `ports/tomari-counts.ts`):
  `tomari_daily_counts (company_id, day, metric)` — `count`, `members` — has **no user column**; `metric` has a CHECK
  (lower-case ASCII, digits, `_`, ≤ 48). `tomari_daily_reports (company_id, day, user_id)` records who already
  reported a day (read by no API), pruned in a report's transaction a week (`TOMARI_REPORTERS_KEPT_EXTRA_DAYS`) after
  its day can take no report — so a server clock stepped back cannot reopen a day for a second report; a company
  whose members stop reporting keeps its last rows (ids only) until the next report.
- **The read** `GET /api/companies/:id/tomari-counts` (owner / admin, else 403; `TomariCountsAnswer`, `no-store`):
  `tomariShownDays` — 28 company days ending the day **before** the report window begins, so no report can change a
  figure once it is shown (two reads can never be subtracted to find one late member's numbers). **Each figure on
  its own needs 5 members** (`fromEnoughMembers`, the floor 気づきの数 uses: `shared/core/small-group-floor.ts`): a figure from fewer is left out of `counts` (`reported`
  null), a day with none is left out entirely. **A family of metrics that add up** (`TOMARI_COUNT_FAMILIES`: 話しかけた
  回数 with its endings and answer times, one time's buckets, where requests went, …) is answered only when every one
  of its figures is from 5 members (`shownTomariFigures`), so a hidden part is never the shown whole minus the shown
  parts. Known limits of k: all five did the same → it says so; one heavy user can dominate `ai_tokens_k`; an owner
  who makes four accounts of their own and has them report can isolate the fifth (the server cannot tell such
  accounts apart; 気づきの数 has the same limit). The company time zone is the fixed default (`composition.ts`), as
  for 気づき.
- Tests: `server/tests/unit/tomari-counts-service.test.ts` (the windows never overlap, refused days; the 5-member
  floor, each figure on its own, a hidden part hides its family, owners' and admins' reports add nothing; a clock
  stepped back; no member column, nobody named, one report per member and day, forgetting who
  reported; text refused in every shape, the table's CHECK, unknown codes dropped; company isolation; owner / admin
  only; the switch — each guard mutation-checked), permission matrix rows.

## とまり's Mac notification (the とまり entrance design 2026-11-30 D11, invariant 8, piece T15)

`client/electron/features/tomari/desktop.ts`, built like 気づき's (below), wired in `main.ts` on とまり's store
(`stateChanged`, after each change of the state file). One notification when a 「頼んだこと」 **became** 「あなたの番です」:

- **The state is T1's**, read from とまり's file (`tomariRefreshed` keeps `state` and `since` there); nothing here decides one.
- **Only where とまり is shown** (T10's gate, `features/tomari/gate.ts`), for the member signed in when the change
  was told and still after the gate answered.
- **Once per change**: the key is `<userId>/<companyId>/<request id>@<since>` (ids and a time, no text), remembered in
  `<userData>/tomari-notified.json` (`fileTomariNotifiedStore`, written atomically) so a restart never repeats it; a request that
  leaves the member's turn and comes back is a new change. The record is written before the notification is shown; not
  written → not shown.
- **Read again just before**: after the gate, とまり's file is read again and only requests still 「あなたの番です」 since the
  same time count.
- **Fresh only** (`TOMARI_TURN_FRESH_MS`, 15 minutes): what became the member's turn while the app was closed, in the quiet
  hours or before the gate answered is never told later — 「昨日から」 (④) and the row above the inbox tell it.
- **At most `TOMARI_TURN_PER_DAY` (3) a day per company on this PC** (this PC's day: とまり's facts live on this PC); a day
  before the one remembered counts as used up.
- **Quiet hours**: nothing outside 9:00–18:00 of a business day by this PC's clock (`inWorkingHours`: weekends and Japanese
  holidays; the company's own holidays are the server's and not known here), and a change that **began** outside them is
  never told (8:59 is not told at 9:00).
- **Not while とまり is in front of the member**: its conversation shown and in view in the focused main window. The chat
  tells main through `tomari:onScreen(companyId | null)` (main window only; anything else reads as not shown):
  `PinnedConversation.onShown` from a sentinel drawn only while the pinned conversation is shown, watched by an
  IntersectionObserver (`src/shared/hooks/useInView.ts`; a frame that keeps the chat mounted out of sight is not in view),
  and main adds `mainWindowHost.isFocused()` and the member who said so (`createTomariOnScreen`; a page that went or a
  closed window forgets it). Not counted as in front: the chat's settings over it, a pinned conversation that went (the
  gate turned off: the last one is told false). What was seen there is remembered as told (no count) and never told later.
  A handed consultation cut off by a restart is 止まりました (T1), never 「あなたの番です」, so the start tells nothing.
- **Words** `tomariTurnNotice` (`client/shared/tomari-asked.ts`): 「頼んだことが、あなたの番になりました」 (or 「頼んだことの N 件が、
  …」) / 「受け箱の上の「頼んだこと」で確かめられます」 — never a title, a consultation, a name or an id. A click focuses the window and
  sends `notifications:openTasks` for that company (受け箱, 「頼んだこと」 at its top).
- Tests: `client/tests/tomari-desktop.test.ts` (the words through the real とまり file; only 「あなたの番です」, once per change and
  again after leaving; read again after the gate; another sign-in; the gate; 3 a day per company, a new day, a day back; quiet
  hours and a change that began in them; on screen, and not later; main's 「in front」 (member, focus, forgotten); the fresh window; across a restart; not remembered → not shown; `tomari:onScreen` from the
  main window only — each mutation-checked), `tests/ui/tomari-conversation.spec.ts` 「main hears whether とまり is in front…」.

## 気づき in the app (stage 1 PR 1-1: main; PR 1-2: the panel)

Main reads 気づき for the company the title bar watches, with the member's session (never in the renderer), and keeps
the answer for the renderer: `client/electron/features/insights/watch.ts` (`createInsightsWatch`), IPC
`insights:state` / `insights:refresh` / `insights:mark` and the event `insights:changed` (`features/insights/ipc.ts`,
payloads `client/shared/insights.ts`, the renderer's ports `src/features/insights/api.ts`). The rules and words stay
the server's; the app draws the answer.

- **When it reads** (design §3-4; never on every look of the title bar, so the requests stay few): the company comes
  on screen (the notices watcher's `onWatch`: start, another company, signed in again); the main window's focus when
  the last read is older than 5 minutes (`createMainWindowHost` `onFocus`); the review window — every 31 minutes (the
  server's 30 and a minute), the first spread over 5 minutes per PC, **only inside working hours of a business day,
  company time** (`inWorkingHours` on the server's clock: this PC's clock plus the skew from the last answer's
  `checkedAt`, so a PC clock that is off neither skips nor adds review windows; company holidays the server decides); the notices watcher's later look that
  found 「あなたの番」 or the notices changed (`onChangeFound`, never its first look), at most once a minute (a later
  one at the end of the gap); and the panel's `insights:refresh` when the answer is older than a minute. One read
  at a time, asked meanwhile → once more after it. About 25–60 requests a member and working day (17 review windows,
  the focus and the changes capped as above); none outside working hours but the focus and the changes.
- **The review**: `POST /me/insights-review` only when a read's answer says `review.due` **and** `pending > 0`
  (nothing waiting: no POST, so the next one found is reviewed at the next read rather than 30 minutes after an empty
  review); its answer is the state kept. A failed POST keeps GET's answer — except 401 (the session ended): nothing is kept.
- **The switch off** (`available: false`), an older server (404) or no membership (403): that one answer, then
  nothing is read — not the review window, the focus, the changes or the panel — until the company comes on screen
  again or the work switches' answer in this app says 「気づき」 is on (`workSwitches:get` / `set` → `onSwitches` →
  `memberSwitch`; only the newest request's answer for the company, and only when the session that asked is still
  the one signed in); turned off there → dropped at once. A mark answered `INSIGHTS_OFF` turns it off too — only if nothing changed since the press (era, session, company).
- **Stale answers**: a company switch, `stop()` (sign-out, quit) or the switch turned off bumps an era; a read whose
  era, company or session scope (server × cookies) changed on its way keeps and tells nothing. What is kept is
  answered only for the company and session it was read with (another sign-in sees none of it). 401 → dropped.
- **Off line / 5xx**: the last answer stays with `unreached: true`; `insightsUncheckedLines` says
  「14:05 からサーバーにつながっていません。それより後のことは確かめられていません」 (the server's `checkedAt`, never this PC's clock)
  and the coverage words.
- **Validated in main** (`insightsAnswerOf`): an answer not of the contract's shape is dropped and the last one stays;
  an item whose key does not parse or whose kind / record disagree with its key, without its words, or repeated, alone
  is dropped; evidence keeps only known fields of their form (dates, ids, a count); words cut at 300; unknown coverage
  and kinds dropped; at most 500 items.
- **Marks** (`insights:mark(companyId, key, input)`): `input` a closed union — `{ mark: 'snooze', until }`,
  `{ mark: 'dismiss', reason? }`, `{ mark: 'checked' }`, `{ mark: 'acted', action }` (`INSIGHT_ACTED_ACTIONS`: opening only) — and the key
  must parse; anything else answers `BAD_REQUEST` with no request. 後回し / 要らない read again at once and answer the
  new state; `acted` does not. The server's refusal words are passed on (≤ 300 characters).
- **The panel** (stage 1 PR 1-2, design §2-1–§2-4): `src/features/insights` — `model.ts` (`insightsPanelView`,
  `insightButtons`, pure), `components/InsightsPanel.tsx`, `hooks/useInsightsSlot.tsx` (its slot, `APP_SHELL_SLOTS`).
  **Placed at the top of 受け箱's list** through the inbox's slot (`useInboxSlot` input `top`, drawn above
  the rows in the 受け箱 column; not under 連絡; with the new 受け箱 on, once
  above its two tabs: "The new 受け箱"): AppShell hands the
  insights slot's `panel(openIds)` in, neither feature imports the other. Head row: the member's own character (`features/watch`
  `WatchCharacter`, composed by AppShell and handed to the slot as `character(state)`: the insights feature imports no
  other feature; seed = the signed-in account id, `rerolls` 0 until choosing another is stored; its only name is
  `WATCH_NAME`, `watch.md`) in the state `insightsCharacterState` gives — something not confirmed (off line, the server's
  coverage) → `stale`, which stands still (owner decision 「確かめられていない」はじっと止まる), insights → `noticed`, none →
  `idle`; reduced motion moves nothing (the watch's CSS). The region's name is 「気づき」 (`INSIGHTS_NAME`, D12). 「気になることが N
  件あります」 (`insightsHeadline`), 「14:30 に確かめました」 (the server's `checkedAt`, `insightsCheckedLine`), ［見張っているもの］
  (what the kinds on look at — `view.watched`, below "The member's tuning" —, 「サーバーで … に確かめました」, 確かめられていないもの plus the fixed 「ACB の外…で送ったメールの返事待ちは見ていません」).
  Then 「確かめられていないもの」 lines (`insightsUncheckedLines`: off line since `checkedAt`, the server's coverage) and,
  always and small, 「ACB の外（Gmail から直接など）で送ったメールの返事待ちは見ていません」 (`INSIGHTS_NEVER_SEEN`). A card
  each for the server's `head` items, **3 at most** (`INSIGHT_HEAD_MAX`); the rest — and what the server keeps quiet —
  under 「ほかに N 件」, folded at first (open, the toggle reads 「たたむ」). A card: the server's two lines (`words`: titles and names were put in by the server with the
  member's reader — the app adds no title or id), **one blue button** and the others, a visible ［確認した］ on the card itself
  (put away at once, no reason asked: 「確認済みにしました」), and 「…」 with 後回し（明日の朝まで /
  来週の月曜まで）and 要らない (`insights:mark`; after 要らない an optional reason, kept on screen even when that was the
  last card). Off line (`unreached`) only opening is offered.
- **A press only opens** (design D5; `InsightPress` has no approving, sending or changing kind — `model.test.ts` fails to
  compile otherwise): ［催促の下書きを作る］ → AppShell's `draftNudge` (`chat.consultAbout { purpose: 'nudge' }`, the task card's
  path; the record's title is read again at the press with the member's session (`getRecordCard`: the server decides
  what they read now, never a title kept from an earlier look; one answered after another company came on screen starts
  nothing — the company era), and a record that cannot be read opens its card, which says why); ［下書きを確かめて送る…］
  → the command **`card.open { kind: 'mail', id: draftId }`** (`commands.md`; handled by `useInboxSlot`: the card where the
  inbox shows its cards, its row's when it is one); ［やることを開く］［待つ日を変える…］［返事は別の所で来た…］ → the record's card
  (`onOpenRecord`, 全社 first from a department not downloaded); ［〇〇さんにひとこと…］ (D6 b) → a consultation about the
  record (`consultAbout`), nothing sent. Each press also sends `acted` with what it opened (counted by the server only).
- **What is open waits** (design §2-1): an insight about the record open in the middle (`activeRecordId`) or the inbox's
  card shown now (`top`'s `shownCardId`: a draft's id matches `evidence.draftId`) is not drawn meanwhile. The consultation
  shown in the chat is not known to AppShell: its insights still show.
- **No consultation's state in 気づき** (とまり design D15 / §9 段2-2, piece U6: the planned 「このパソコンの相談の気づき」 was
  replaced, so a consultation's state shows in one place only): what とまり handed on is in 「頼んだこと」, every other
  consultation in 「AIへの相談」 (the list's own statuses). ［見張っているもの］ says so (`insightsConsultationsLine`: with とまり
  shown it names 「頼んだこと」, without it only 「AIへの相談」), and a stall of a record 「頼んだこと」 waits on is raised here
  only (`tomari-requests.ts`: the request stays 「待っています」). The character is 「とまりに話しかける」 where とまり is shown
  (`chat-and-agents.md` "Calling とまり"; the old 「ACB に聞く」 is never built). Test: `tests/ui/insights-panel.spec.ts`
  「the character talks to とまり…」.
- **Nothing at all only while the member's switch is off** (`available: false`, the default). **While it is on the panel
  always shows** (design §2-4, owner report 2026-11-30: silence must never read as 「何も止まっていない」 — no notice is not
  safe): with no card to show (none, or only ones about what is open now) it is the compact head row alone (`quiet`, no
  cards, no fold): the character `idle` and 「いまは気になることはありません」, the check time, ［見張っているもの］ and the always-small
  line. Not confirmed → the character `stale` and honest words (`insightsQuietHeadline`, `client/shared/insights.ts`):
  never checked yet (no `checkedAt`) → 「まだ確かめられていません」 with `INSIGHTS_NOT_CHECKED_LINE` 「まだサーバーで確かめられて
  いません。気になることがあるかどうかは、つながってから分かります」 and no check time; found but kept for a later review (the
  answer's `pending`: the day's or the review's limit) → 「いま出すものはありません。前回の確認で、出すのを待っているものがあります」 (audit 12-17
  H12: never 「気になることはありません」 then); off line since the last check →
  「気になることは見つかっていません」 with the check time and 「14:05 からサーバーにつながっていません…」. After the last card is
  put away the quiet row stays (the optional reason under it).
  Read when the company comes on screen, when main says it changed, and when the panel's spot comes into view
  (`insights:refresh`; main reads only when its answer is older than a minute) — no new effect (`useIpcEvent`,
  `useWhenVisible`). An answer or a press answered for another company is dropped.
- Tests: `src/features/insights/model.test.ts` (off → nothing; on + empty or only open ones → the quiet row, idle, the
  check time; never checked / off line → honest words, stale; the character's state; 3 at the head, the rest and the quiet ones folded;
  what is open waits; each kind's blue button and only opening; no id or kind code in the words; off line lines),
  `tests/ui/insights-panel.spec.ts` (at the top of 受け箱, the fold, ［見張っているもの］, each button's target
  and `acted`, the card shown and the record open hide theirs, 後回し / 要らない and the reason, off line without 「…」,
  the switch off → no panel; on + empty → the compact quiet row with とまり idle and the check time; on +
  off line / never checked with none → stale and honest words; the character's state, still when not confirmed and under reduced motion; the always-shown line; a title read for the nudge; the reason after the last card, then the quiet row) —
  mutation-checked.
- **The Mac notification** (stage 1 PR 1-3, design §2-5 D3 / D4, §5-2; `features/insights/desktop.ts`): only from a review's
  answer that was kept (watch.ts `onReviewed`: the `POST …/insights-review` answered for the era, company and session that
  asked — never a GET's, a failed review's or a stale one), when the server allows one (`review.desktop`, inside working
  hours of a business day, not absent, compare-and-set — so of two PCs only the one that made the review may notify).
  **How many a day** (one place, audit 12-17 M07): the member's `desktopPerDay` (設定 → AI に任せること → 「気づきを出す」, kept
  on their PC per account × company and sent with each read and review — `InsightTuning`, `shared/core/insights.ts`),
  **default 2** (`INSIGHT_LIMITS.desktopPerDay`), **0–5** (`INSIGHT_TUNING_LIMITS.desktopPerDay`); the server counts it per
  member and **company** day, and this PC counts again in one record **for all companies together** (the company on
  screen's value is the limit, so with two companies the PC's count may stop one first; an answer of an earlier day than
  the one remembered counts as used up, so the count never starts again backwards). On top of that, this PC: each insight
  once (`<userData>/insights-notified.json`, `<companyId>/<key>` and the day's count — no text; kept across a restart);
  only inside 9:00–18:00 of
  the answer's `checkedAt` (the server's company time, never this PC's clock); only keys among the answer's items at the
  head, of a kind not muted; nothing while unreached or off. The record is written before the notification is shown,
  and not written → not shown (lost rather than twice). **Words** `insightsDesktopNotice` (`shared/core/insight-words.ts`,
  the owner reviews them): 「気になることが N 件あります」 / 「受け箱のいちばん上の「気づき」で確かめられます」 — the lock screen shows
  them, so never a title, a person's or customer's name, a folder, an id or the cards' `words`. A click focuses the window
  and sends `notifications:openTasks` for that company (the inbox opens; its top is 「気づき」); another company on screen
  meanwhile → it only focuses.
- **The member's tuning** (owner decision 2026-12-15; 設定 → AI に任せること, under 「気づきを出す」 while it is on,
  `InsightTuningCard`): each kind on / off and its threshold, new insights a day (`freshPerDay`) and Mac notifications a day
  (`desktopPerDay`). **Kept on this PC only**, per account × company (`config.json` `insightTuning[<userId>][<companyId>]`,
  `features/insights/tuning.ts`; IPC `insights:tuning` / `insights:setTuning`), and only what differs from the defaults
  (`insightTuningInput`); nothing kept = today's values. The server stores none of it: main sends it with every read
  (`GET /me/insights?tuning=<JSON>`) and the review (`POST /me/insights-review { tuning }`), read again at each request.
  **One rule for the bounds**: `readInsightTuning` (`shared/core/insights.ts`, `INSIGHT_KIND_TABLE`'s min / max,
  `INSIGHT_TUNING_LIMITS`) — the app never keeps or sends a value it refuses, and the server answers 400 `BAD_INSIGHT_TUNING`
  (nothing read, nothing written) for one out of bounds, another key, not JSON or over 2000 characters. A kind turned off is
  not read at all (its reader does not run: `insightReadsOn`). The desktop's own day limit takes `desktopPerDay` too (0: none).
  **The bodies** (Codex reviews 1–2): the review and 「確認した」 take `optionalServiceBody` (`routes/guards.ts`): zero length
  → left out; not JSON (whitespace too), JSON `null` or longer than the tuning may be → 400, nothing written (never read as left out, which would review with the
  defaults or put an insight away; `tests/integration/insights-bodies.test.ts`). **A tuning saved while a read is on its way**:
  neither its GET's nor its review's answer is kept or told (`watch.ts` `tuningMoved`, asked after each request), and no
  review follows the GET; the read the change asked for reads and reviews with the new one. A save the disk refused leaves the kept tuning as it was (a new config object to `save`). **［見張っているもの］
  follows the tuning**: the answer's additive `watching` (the kinds this read looked for; an older server's answer without
  it → the kinds on by default) less the muted kinds gives the lines (`insightsWatchedLines`, one per thing read,
  `INSIGHT_READS_WORDS`); none → 「見張っている種類がありません」 and 「いまは、どの種類もオフです…」 (silence never reads as
  「何も止まっていない」).
  Tests: `server/tests/unit/insights-tuning.test.ts`, `client/tests/insights-tuning.test.ts`, `insights-desktop.test.ts`
  「the member's own day limit…」, `tests/ui/my-switches.spec.ts` — mutation-checked. 確認した: `server/tests/unit/insights-checked.test.ts`,
  `insights-watch.test.ts`, `tests/ui/insights-panel.spec.ts` 「「確認した」 on the card itself…」, `admin/tests/insight-counts.test.tsx`.
- Not yet: the 「閉じていた間」 line, the character's 「動いている」 /
  「済んだ」 states (after a press; design §9), the mute question after three 要らない (design §2-3).
- Tests: `client/tests/insights-watch.test.ts` (the switch off and 404 / 403: nothing more asked; the review only when
  due and waiting, its answer kept; a failed review; off line; a company switch, sign-out and new cookies on the way;
  another session sees nothing; malformed answers and items; working hours; the focus and change throttles; marks
  checked before any request, forwarded, re-read; the notices watcher's `onWatch` / `onChangeFound`; the work
  switches' `onSwitches` (failed, another session's or an older answer not told); a 401 on the review; the server's
  clock for working hours; a press answered after a sign-in — each guard mutation-checked),
  `client/tests/insights-desktop.test.ts` (the Mac notification: no title, name, customer, id or key in its words; the day's
  limit on this PC by the server's day, a new day again; once per insight across a restart, per company; quiet hours by
  the server's answer; only what the server allowed, at the head, not muted, not off or unreached; not remembered → not
  shown; only a review's kept answer is told — mutation-checked), `client/tests/ipc-insights.test.ts` (through the real
  main.ts: the session only in the request, never in the answer; a bad press reaches no server; a sign-out drops it).

## Tests

`server/tests/integration/plugin-operations.test.ts` 「the stage moves by itself…」 (`ai_changed` to
the assignee only — also their own AI's, another member's AI's; its text, reason and operation; the
assignee's undo and another member's refusal; gone when they cannot read; the morning section listed,
cleared by reading and by undoing — mutation-checked), `client/tests/notifications.test.ts` (the
operation kept only as plain ids),
`server/tests/unit/notifications.test.ts` (one morning summary per business day per member with
a turn — none on a holiday, a weekend, before 08:30 or first run after 15:00, never twice, counts
built when read, gone when the kind is off; only this week's turn counted — a member with only
resting tasks is not greeted; 「明日が期限」 once per due value to the assignee on the
last business day before it, not for a cancelled task, again for a moved due; `asked` once per
assignment for a person, someone's AI, the own AI's hand-over and 引き受け待ち, never the requester —
mutation-checked; `from_message` once per record for the own AI's create or hand-over from a
message, not for a person's own create, the AI's task without a message, its later actions or a
later `assign` to the member, only to the assignee and gone when they cannot read it —
mutation-checked; a member never receives nor marks another's;
cross-company; the push is kind + version only, to the told members, never the actor; gone when
access is lost; read state shared by two service instances = two PCs; default kinds and switches;
overdue once, the next business morning, only for the requester; stuck AI turn after 24 h),
`server/tests/unit/record-task-acceptance.test.ts` (accepted → the requester told; still waiting
a business day later → told once, not before, nobody else),
`server/tests/unit/absences.test.ts` (the delegate's copy only when they can read; the stops to
the manager; no chains),
`server/tests/unit/server-clock.test.ts` (nothing moves before its time; a second run does
nothing more; the AI's turn only with the assignee's 自動で進める; an owner-only record's notices only to its
owner; another company untouched and still run when one fails; one company's backlog capped per
run; no overlapping runs), permission-matrix rows,
owner-only record's notices only to its owner (not other members, not owners/admins; no row, no
signal), `client/tests/notifications.test.ts` (signal only refetches, content-carrying event dropped, an
unknown kind dropped without closing, session in the header, Mac notification only for new items;
a fresh notice once per PC across a restart, also on the first look, the morning summary's click
sent as `notifications:openTasks`, `asked` speaking for its new turn item; the count is only this week's turn),
`client/tests/ui/title-bar-notices.spec.ts` (the title bar's ［受け箱］, "The title bar's ［受け箱］" above) —
each mutation-checked.

## Not yet

Opening the consultation a record belongs to
(S12); a per-company time zone (none in S6 either: `timeZoneOf` is the one place); notices for a reply to an
interaction or a stopped HubSpot exchange (their events come with stage 3).
