---
paths:
  - "shared/core/business-days.ts"
  - "shared/core/task-settings.ts"
  - "shared/core/affiliation.ts"
  - "server/src/services/affiliation.ts"
  - "server/tests/integration/affiliation.test.ts"
  - "server/tests/unit/affiliation-core.test.ts"
  - "client/tests/affiliation-read.test.ts"
  - "client/electron/services/my-affiliation.ts"
  - "client/src/features/workspace/affiliation.ts"
  - "client/src/features/workspace/hooks/useMyAffiliation.ts"
  - "client/src/features/workspace/affiliationStore.ts"
  - "client/src/features/workspace/hooks/useAffiliationPlaces.ts"
  - "shared/types/task-settings.ts"
  - "server/src/services/task-settings.ts"
  - "server/src/services/task-acceptance.ts"
  - "server/src/routes/task-settings.ts"
  - "server/src/ports/task-settings.ts"
  - "server/src/adapters/sqlite/task-settings.ts"
  - "server/tests/integration/task-settings.test.ts"
  - "server/tests/unit/task-settings-core.test.ts"
  - "admin/src/app/companies/*/advanced/work/**"
  - "admin/src/app/companies/*/advanced/calendar/**"
  - "admin/src/components/advanced/task-settings-page.tsx"
  - "admin/src/lib/task-settings.ts"
  - "admin/src/components/departments/department-members-dialog.tsx"
  - "admin/tests/task-list.test.tsx"
  - "shared/core/work-switches.ts"
  - "shared/types/work-switches.ts"
  - "shared/core/record-switches.ts"
  - "shared/types/record-switches.ts"
  - "server/src/services/record-switches.ts"
  - "server/src/services/work-switches.ts"
  - "server/tests/unit/work-switches.test.ts"
  - "client/shared/work-switches.ts"
  - "client/electron/features/work-switches/**"
  - "client/tests/work-switches-ipc.test.ts"
  - "client/src/features/settings/components/MySwitchesSection.tsx"
  - "client/src/features/settings/hooks/useWorkSwitches.ts"
---

# Tasks: company task settings, business days, department membership

Stage 2 (やることの一覧・本体), S6. Owner decisions of 2026-11-01 (plan「段階2・3 作業の分け方」).
The task list screen, the AI's turn running by itself and the shared inbox come in later PRs
(S7b, S10, C6); this is what they read.

## Company task settings (`GET|PUT /api/companies/:id/task-settings`)

- One JSON document per company (`task_settings`, behind the company handle:
  `companyData.forCompany(id).tasks`), shape and validation in `shared/core/task-settings.ts`
  (`parseTaskSettings`, re-run on every read; a stored document that no longer validates falls
  back to the defaults). Every member reads it (the app needs it); only owner/admin change it —
  department managers do not. `PUT` takes the whole document.
- `taskListDepartmentIds`: departments that show the task list; `null` = every department (the
  default, also departments created later). **No longer read on the app's screen** (design memo 2026-12-11 §3, order 7,
  2026-12-12): it chose by the department tab, which is gone; the やること tab shows whenever records and 「やることの一覧」
  are on (`taskTabShown`). The admin's 「どの部署で、やることの一覧を使いますか？」 still stores it (admin work later). Ids must be departments of the company (another
  company's id is refused exactly like one that exists nowhere); departments deleted later are
  dropped on read. **The admin console no longer asks it** (「どの部署で、やることの一覧を使いますか？」, owner
  decision 2026-12-12): the value is still read and answered as today until the app's department bar goes
  (nobody's screen changes before), and is not read after that — then 「使う機能」 and each member's 「使う記録」
  decide. The console saves it back unchanged and tells a company that narrowed it (not `null`) in one line that it
  moves to 「使う機能」 and 「使う記録」 (`admin/tests/task-list.test.tsx`).
- `reply` (返事の目安 of a message that names no deadline): `next-business-day` (翌営業日, the
  default) or `same-day` (当日中) with `sameDayCutoff` (`HH:MM`, default 17:00). Only `same-day`
  uses the cutoff.
- `autoRun` (自動で進める): `enabled` = 使ってよいか (default **on**, owner decision 2026-11-01; an
  admin turns it off for everyone), `memberDefault` = 各自の初めの値 (default **on**, 2026-11-02;
  missing in an older document → on), `dailyLimit` per member per day (default 30,
  1–500), `stopAfterFailures` in a row (default 3, 1–20). Sending and approving are always pressed
  by a person whatever this says (approvals.md, outbound-mail.md); the runner (S10) enforces the
  limits. Whether it is on for a member: "Each member's switches" below.
- `readIncoming` (受信を読む, 2026-11-02): `allowed` (default **on**) and `memberDefault` (default
  **off**); missing in an older document → those defaults. It is the company's **one** switch for
  reading members' mail and Slack: Google's company `inbox` feature reads and writes it
  (`google-connector.md` "One consent"; `setReadIncomingAllowed`).
- `meetingTasks` (会議から AI が作るやること, owner decision 2026-11-02, plan F): `propose` (案として出す,
  the default) — the AI's homework of a meeting is a proposal a person adds or puts away — or
  `create` (自動で作る) — a task at once, as before (`records.md` "Task version 11"). A document
  without it reads the default. Admin: the card 「会議から AI が作るやること」.
- `acceptance` (引き受け, owner decision 2026-11-01; `records.md` "Acceptance"): when a request
  someone else is asked to do counts as accepted by itself — `sameDepartment` (the asker and the
  assignee belong to a common department), `managerToMember` (the asker manages a department the
  assignee belongs to), `meetingHomework` (the AI made it as homework of a meeting the assignee
  attended: the task's `meeting` link); default all **on**, so only asking someone in another
  department (or someone who belongs nowhere yet — membership starts empty) waits in 引き受け待ち.
  Owner-only and one's own tasks never wait. `services/task-acceptance.ts` answers through the
  company's handle only. A stored document (or an older admin console's `PUT`) without
  `acceptance` takes these defaults rather than failing.
- `bundleName` (束ねるものの名前, owner decision 2026-11-02): what the core's ordinary 束ねるもの
  (`project`) is called in this company — one name for the company, default 「プロジェクト」, one
  line of 1–20 characters (NFC, trimmed). A document (or an older admin console's `PUT`) without
  it reads the default. Departments with a business plugin's kind use that kind's own name
  (`records.md` "Bundle kinds"). Admin: the card 「やることを束ねるものの名前」.
- `companyHolidays`: the company's own days off (`{ date: YYYY-MM-DD, name }`, ≤ 400, years
  2000–2100), stored sorted.

- `teamMode` (チームの進め方, owner decision 2026-11-02): default **off**; missing in an older
  document → off. On: the team's steps on a task are offered (引き受け待ち, 確かめる人・レビューと
  差し戻し, 受けられない, 代わりの人; only on tasks with someone else involved). Off: one's
  own task (未着手 → 進めている → 完了 / やめる) and 人に頼む. 返事待ちにする is in the card's 「…」
  either way (owner decision 2026-11-03, `tasks-ui.md`). The company's alone (no member choice);
  the app reads it as `teamMode.on` of `GET /me/work-switches` (`workSwitches:get`). The task card
  reading it is the screen's (画面乙); the server does not refuse team actions by it yet.

## 「使う機能」 (owner decisions 2026-11-07)

The company's feature switches (`GET|PUT /features`, `company_features` behind the handle's `tasks`)
live next to the task settings but in their own table: `records.md` "Features on and off".

## Each member's record switches (「使う記録」, design 2026-12-11; no screen yet)

Which kinds of records a member uses: `tasks`, `meetings`, `messages`, `replyRequests`, `decisions`, `projects` —
`on` / `off`, 会議 also `hidden` (裏で読む: not shown, still read). One judgement, `recordSwitchAnswer`
(`shared/core/record-switches.ts`): `show` and `runs`. The member's choice, else the company's 最初の値, else **on**: a
company and a member that set nothing see no change.

- Not a permission, and never mixed with 「使う機能」 (`features`: *can* the company use it): a caller asks both, and
  `taskList` (a screen's switch) is never held against `runs`.
- Stored apart, only what was chosen: `company_record_switches`, `member_record_switches` (a leaver's row goes with
  `removeMember`). `GET|PUT /me/record-switches` (their own), `GET|PUT /record-switch-defaults` (`PUT`: owner / admin);
  `PUT { switch, value }`. A change sends the `records` signal (the member's own apps; the company's: everyone's).
- **One question, `recordSwitches.answer(company, member, which)`** → `{ show, runs }`; `composition.ts` hands each service
  only that. A read that fails answers on (as today), except 来た連絡, which then takes nothing in (`takesMessages` null: not read yet, not off).
- **Who follows** (always the one member's own, never another's): 会議 not running → their calendar finds no meeting (still
  read for private events), their AI reads no minutes unless they press, no 「議事録を確認する」, no job starts from a meeting
  (`minutes.md`); 来た連絡 (`inbox.md`); notices about a kind not shown (`notifications.md`, `record-switch-notices.ts`).
- **Their AI by itself** (`services/own-ai-makes.ts`, 409 `RECORD_SWITCH_OFF`): in a built-in 「AI の番」 step's run no やること,
  決めたこと or 返事のお願い of a kind turned off — unless it is for someone else (their task, from a meeting others are
  on, or from a department's message). A business plugin's step and a job go on. A consultation is only told (`onlyWhenAsked` of `GET /records-ai/types` →
  `onlyWhenAskedInstructions`, `client/electron/records/tools.ts`): nobody can tell there what was asked for.
- `GET /me/decide?include=handed` (`decide-list.md`): nothing asked of a member is missed.
- `GET /record-switch-defaults` answers owners / admins also `following` (per switch, the current members who never
  chose it): the admin's 「○人の画面が変わります」 for a change of the 最初の値; and `members` (the company's member count):
  turning a kind's feature off or on (使わない ↔ the rest) reaches everyone, those who chose included, so that is said as
  「会社の全員（N人）」, never as `following` (which is 0 when all chose; review of the admin-departments PR). Nobody else
  learns who chose.
- Admin console 「使う機能」 (`admin/src/components/advanced/features-page.tsx`, design 4-2 / 4-3): one choice per kind —
  最初から出す (`on`) / 最初は出さない (`off`) / 使わない (its feature off, `RECORD_SWITCH_FEATURE`) and for 会議 裏で読む
  (`hidden`); no new storage (rule: `shared/core/record-use.ts`). One choice is **one request**, `PUT /record-use
  { switch, use }` (owner / admin; `services/record-use.ts`): the feature and the 最初の値 are written in one transaction,
  only what differs, so a failure never leaves the feature on with the old 最初の値 and the screen knows no order (the two
  older endpoints stay for an older console). Every change asks first with the count; 使わない says that kinds sharing
  the feature (来た連絡・返事のお願い) stop together. A new company picks 「業務に集中」 (everything but 会議 `off`, 会議
  `hidden`) or 「全部使う」 (every switch `on`) when it is made: `POST /api/companies { startingShape }` stores it in the
  creation's transaction (absent = nothing stored, as before; unknown → 400 `INVALID_STARTING_SHAPE`). The shapes
  (`STARTING_SHAPES`) name every switch, so a new kind cannot be forgotten. 「詳しい設定」 says 「変えています」 when a
  feature or a 最初の値 is not as it starts (`featuresChanged`, 「業務に集中」 included). Tests:
  `admin/tests/features.test.tsx`, `admin/tests/belonging.test.tsx`, `server/tests/integration/record-switches.test.ts`,
  `company-creation.test.ts`, `server/tests/unit/record-use.test.ts`.
- Tests: `server/tests/unit/record-switches.test.ts`, `record-switch-rules.test.ts`, `tests/integration/record-switches.test.ts`.

## Each member's switches (設定 →「AI に任せること」, formerly 自分の設定; owner decision 2026-11-02)

- 受信を読む and AI が自動で進める are each member's own, within the company's (rule:
  `shared/core/work-switches.ts`; the company's side: `workSwitchPoliciesOf` over `autoRun` and
  `readIncoming`). On = the company allows it **and** (the member's choice, else the 初めの値). A
  switch the company does not allow is off for everyone and cannot be turned on (409
  `WORK_SWITCH_COMPANY_OFF`, nothing stored); turning off is always kept.
- **「AI に完了を頼めるようにする」** (`aiCompletes`, owner decision 2026-11-26): the third switch, **the member's alone**
  — `MEMBER_ONLY_POLICY` (always allowed, starts off; not in the task settings, no company or admin setting reaches it).
  On, the member's own AI may complete their やること and end their 返事のお願い when they ask in a conversation
  (`records.md` "The AI at the member's request"). `GET` answers it as the optional `aiCompletes`; the app shows it only
  then (`MySwitchesSection.tsx`). Test: `server/tests/integration/ai-asked-close.test.ts`. It governs every such action but a
  correction of words: 「件名・目的を直す」 by the member's AI (task version 16) needs no switch (`records.md` "Task version 16").
- **「気づき」** (`insights`, orchestrator design 2026-11-28, stage 0): the fourth switch, also **the member's alone**
  (`MEMBER_ONLY_POLICY`, starts off in stages 0–1; design D7 decides stage 2). On, `GET /me/insights` answers the
  watch (`notifications.md` "気づき"). `GET` answers it as the optional `insights`; no screen shows it yet.
- Stored per member behind the handle (`member_work_switches`, `tasks.workSwitches` /
  `saveWorkSwitches`; a leaver's row goes with `removeMember`). When the table is first made
  (`migrateMemberWorkSwitches`, once), a member who read incoming messages — Google's 受信を読む
  granted and not turned off, or Slack's reading granted and not turned off — gets 受信を読む
  chosen on (Google's own toggle turned off → chosen off), so the 初めの値 "off" changes nothing
  for them.
- `GET|PUT /api/companies/:id/me/work-switches` (`{ switch: 'readIncoming' | 'autoRun' | 'aiCompletes' | 'insights', on }`, any
  member, their own only) → `MyWorkSwitches` (`shared/types/work-switches.ts`: per switch `on`,
  `allowed`, `companyDefault`, `chosen` (null = never chose); 受信を読む adds `connected: { mail,
  chat }` — what Google / Slack let ACB read, so the app can offer 「Google で許可」), plus the
  company's `teamMode: { on }` (read only here; `PUT` takes only the two switches) and
  `channels: { mail, chat }` — whether a usable connector serves the company's `mail` / `chat`
  role now (`connector-roles.md`; `choice-needed` counts as connected; asked per request through
  `channelsOf`, late-bound in `composition.ts`; a failure leaves the field out). App: IPC
  `workSwitches:get` / `workSwitches:set` (`client/electron/features/work-switches/ipc.ts`,
  `client/shared/work-switches.ts`). The screen: 設定 →「AI に任せること」 (the settings open on it;
  `client/src/features/settings/components/MySwitchesSection.tsx`, `hooks/useWorkSwitches.ts`): a switch
  the company does not allow is greyed out and cannot be turned on, with the amber notice
  「会社の設定で止まっています（使いたいときは、管理者に相談してください）」 (the notice itself is not faded;
  a change the server refuses with `WORK_SWITCH_COMPANY_OFF` is a warning callout, not an error:
  design-system.md 「止まっている」の色);
  **a company with neither mail nor chat** (`companyHasMailOrChat`, `client/shared/work-switches.ts`:
  `channels` both false; absent = connected, as before) shows no 受信を読む switch, only the line
  「Gmail・Slack をつなぐと、返事の追いかけを AI がします」 (`CONNECT_MAIL_CHAT_TEXT`; owner decision
  2026-11-03: tasks are complete without Gmail / Slack, the follow-up is a bonus when connected,
  and this is the one place that says so — nothing on the task screens; the Google / Slack sections
  where one connects stay);
  a refused change shows the server's words and reads the switches again
  (`client/tests/ui/my-switches.spec.ts`).
- Who follows it: **自動で進める** — the AI's turn runs on the assignee's PC, so the PC asks its
  member's own (`aiTurns:settings`, `ai-turns.md`) and the server clock moves a wait that is over
  to the AI's turn only when the record's **assignee** has it on (`autoRunFor`; no assignee → the
  初めの値; `notifications.md` "The server clock"). Off: work still arrives (a minutes check is
  still delivered), only the AI's work waits for ［AI に進めてもらう］. **受信を読む** — the Google
  client refuses `gmail.readonly` calls (`off` when the company does not allow it, `feature-off`
  when the member's own is off; `google-connector.md`), Slack's signals are dropped
  (`slack-events.ts` `readsIncoming`), and the one consent does not ask `gmail.readonly` of a member
  whose own is off. Google's member toggle `PUT /me/google/features { feature: 'inbox' }` writes this
  switch (one switch, not two).
- Tests: `server/tests/unit/work-switches.test.ts` (the carry-over once, company off refuses,
  choices apart, `channels` per company and left out on a failure), `google-inbox.test.ts`
  (`channels` follows Google switched off / on, another company without Google),
  `client/tests/ui/my-switches.spec.ts` (no 受信を読む switch without mail / chat), `task-settings-core.test.ts` (the rule, older documents), `server-clock.test.ts`
  (the assignee's own decides), `slack-connector.test.ts`, `google-inbox.test.ts`,
  `google-one-consent.test.ts`, `client/tests/ai-turn-claims.test.ts`,
  `client/tests/work-switches-ipc.test.ts`.

## Business days and the reply 目安 (`shared/core`)

- `business-days.ts`: weekends + Japanese public holidays + company holidays are off.
  Public holidays are **calculated** from the current law (fixed dates, Happy Mondays, the
  equinox approximation valid 1980–2099, 国民の休日, 振替休日) — no network call and no yearly
  table. Year-specific changes by law (as for the 2020/2021 Olympics) go into `LAW_EXCEPTIONS`
  with a test row of the published list. `tests/unit/task-settings-core.test.ts` pins 2026–2030
  against the published lists.
- `replyTarget(receivedAt, settings.reply, holidayDates)` → `{ date, dueAt }`, in **Japan time**
  (UTC+9), not the server's zone: 翌営業日 = the first business day after the day it arrived;
  当日中 = that day when it arrived on a business day strictly before the cutoff (17:00 sharp is
  "after"), else the next business day. `dueAt` is the end of that day in Japan.

## Department membership (所属する部署, `GET|PUT …/departments/:id/members`)

- A new, explicit concept: who belongs to a department. One person may belong to several
  departments. Used for: which departments' task lists a person sees, the shared inbox being
  the department's turn, managers moving a leaver's tasks (S13) — and **who writes** in a
  department created since 2026-11-06 (owner decision): `POST /departments` gives its scope
  `everyone: read` + `department <id>: read + write` (rule subject `department`,
  `shared/core/permissions.ts`; `seedDepartmentMemberWriting`), so everyone reads, only the
  people who belong (plus owner/admin) write, and changing who belongs changes who writes.
  Nobody belongs at first, so until someone is added only owner/admin write there. Departments
  created before, and the company's default departments, keep their rules (none: they inherit
  `everyone: read + write`); nothing was migrated.
- `department_members` (behind the handle; a trigger refuses a row whose company is not its
  department's; `ON DELETE CASCADE` with the department). Any member reads; owner/admin and
  **that department's** managers replace the set (`{ userIds }`, members of the company only,
  ≤ 1000, `force?`). Check order: who → department exists → body. The change runs under the
  permission editor's outdated-app guard over the whole company (`guardWrite`, roots `['']`:
  a department rule may sit on any folder), so taking someone out of a department where only
  its people write answers 409 `OUTDATED_CLIENTS` while their app cannot recover from
  `[WRITE_DENIED]`; `force: true` is owner/admin only (a manager's → 403 `FORCE_NOT_ALLOWED`).
  A member removed from the company is removed from every department of it
  (`services/companies.ts` `removeMember`).
  Every change of who belongs (this route, an invitation's 所属, a member leaving) is recorded in
  `permission_history` (`department-members`; `server.md` "Groups and read-restricted places"), and
  a department's deletion with who belonged (`department-delete`).
- The admin console's line on 所属 (「それぞれの部署に、だれが所属していますか？」 and its dialog,
  `membershipNote` in `department-members-dialog.tsx`): with the shared folder, who belongs edits a
  new department's folder and everyone reads it; without it (`folderKind: 'none'`), who sees a
  department's things is its 「見られる人」 — never 「見るのは全員できます」 there
  (`admin/tests/company-without-folder.test.tsx`).
- Starts empty for every department: nobody belongs until an admin or manager says so.
- A manager may take people off, but only owners / admins add people to a department whose people may read a
  read-restricted place (`READERS_OWNER_ONLY`) or use a company key through 所属 (`KEY_USERS_OWNER_ONLY`,
  `key-broker.md` "Who may use a company key"). **One rule for every way people are added**: `addHeldBack` in
  `services/task-settings.ts`, asked by a department's `PUT …/members`, by the 所属 dialog's
  `PUT /department-memberships/:userId` (below) and for `GET /department-memberships`' `mayChange` (per department the
  viewer may change: `add`, and `why` not), which the console uses to grey a department out with the reason. Tests:
  `server/tests/integration/broker-access-changes.test.ts`, `admin/tests/belonging.test.tsx`.
- **所属なし** (design 4-3: without the app's department bar, 所属 is the one clue to whose department Skills and AI
  instructions reach a member): `GET /department-memberships` (any member) answers every member's departments at
  once, and owners / admins `withoutDepartment` — members in no department, while the company has one, minus those
  marked 「このままでよい」 (`PUT /home/without-department { userId }` from the home, answering the home, or `PUT
  /without-department-ok { userId }` from 「部署」, answering the memberships only; owner/admin; a mark in
  `admin_setup_marks`, `WITHOUT_DEPARTMENT_OK`; changes nobody's access). The admin home lists them too (`attention.withoutDepartment`).
  The console asks on the home and 「部署」 and shows 「所属」 in the members table (`components/departments/belonging.tsx`).
  Its dialog sends **only the departments changed in it**: `PUT /department-memberships/:userId { add, remove, force? }`
  (owner/admin; a manager for the departments they manage, adding only where `addHeldBack` lets them, never `force`)
  puts that person in / takes them out of each named department against its list as it is then, all in one transaction
  under the outdated-app guard (one refused department writes none); departments not named are left alone, so a dialog left open never
  undoes another admin's change (which could give back a folder's access; review of the admin-departments PR, P1).
  Tests: `server/tests/integration/admin-home.test.ts`, `task-settings.test.ts` 「one person's 所属…」,
  `admin/tests/belonging.test.tsx`.
- Absences (代わりの人, `records.md` "Absence and the delegate") are stored next to it
  (`member_absences`, same repository) and use it: a department's managers set the absences of
  the people who belong to it.

## Each member's affiliation (`GET …/me/affiliation`, design memo 2026-12-11 §3, step 3)

What followed the department tab is answered from 所属 instead; the tab went in order 7 (2026-12-12).
- **Three states, one copy** (`shared/core/affiliation.ts`): `loading` / `unreadable` / `known` (`Affiliation`);
  `homeDepartment` = the first department the member belongs to **in the company's order** (sort order), `none` when
  they belong nowhere, `unknown` while not read. **Not readable is never 全社, and `none` is not 全社 either**: the
  caller asks the member, or keeps the thing theirs alone. `affiliationFromAnswer` reads the server's answer strictly.
- **Server** `GET /api/companies/:id/me/affiliation` (any member, their own, `no-store`; `services/affiliation.ts`
  through the company's handle) → `MyAffiliation` (`shared/types/task-settings.ts`): `departmentIds` / `departments`
  (company order), `home` (or null), `bundleKind` (the home department's kind, else the company's; null when records
  are off). **Contract for the users** (who switch to it with the tab): a new 案件・プロジェクト's name is `bundleKind`;
  a request's default place is `home` — with `home: null` or `unreadable`, ask (or owner-only), never 全社.
  `defaultBundleFolder` (`bundle-place.ts`) is the server's (the AI's create); the app no longer calls it.
- **The app's reading** (`features/workspace/affiliation.ts` `readAffiliation`, `hooks/useMyAffiliation.ts`): the
  server's answer, else (an older server without `/me/affiliation`) the older per-department read
  (`companySetup:myDepartments`), else `unreadable`; `loading` until main answers. **Main's one reader**
  (`electron/services/my-affiliation.ts`, made in `main.ts` for the IPC and the chat's instruction texts): the company id
  is checked before it goes into the URL, no redirect is followed, a server out of reach answers the 所属 read a moment
  ago for the same member, and a refusal (401 / 403 / 404: no longer a member) or a sign-out / another account drops it; of reads
  at the same time only the one begun last changes what is kept
  (`tests/affiliation-read.test.ts`). **One copy per account × company** in the window (`affiliationStore.ts`, kept the
  one way `recordSwitchesStore` is too: `stores/accountCompanyReads.ts`): drawing only looks (the first read starts from
  the subscription), everything held is read again when the window comes back to the front (kept until the new answer;
  asked again while a read is on its way, one more read follows it), and a sign-out or another account forgets it and drops an answer still
  on its way, so one person's 所属 never places another's requests or 案件 on a shared PC (Codex review;
  `affiliationStore.test.ts`). 今日のフォルダ reads the same copy
  (`useTodayFolder`; it had a read of its own). **Every place taken from it is worked out in one pure function**
  (`affiliationPlaces`, through `hooks/useAffiliationPlaces.ts`; AppShell only receives it). The server's answer decides
  the member's departments, the home one and its 案件・プロジェクト kind (`departments`, `home`, `bundleKind`); only for an
  older server without it are they worked out there (the first of 所属 in the company's order; the kind from the task
  list's kinds, `olderBundleKind`). From it: `request` (every department,
  the home one chosen) and `onThisPc` (the member's departments downloaded here, else every department here; the home, or
  the one there is) — `loading` while 所属 or the departments are read (a failed department read waits too), `company`
  only in a company **known** to have no department at all. The Skill tab lists 全社 plus every `onThisPc` choice and the
  new / copy dialogs offer exactly those (`skillPlacesOf`), so a Skill made always shows and runs; a dialog opened before
  所属 arrives takes the default once it does, and with one choice takes that one (`chosenPlace` in
  `shared/lib/chosenPlace.ts`; `WhereWorkGoes` in `src/types`). 「新しい〇〇にする」 (`chosenBundlePlace`) takes one choice
  only when it is 全社 in a company with no department: one department is never chosen for a member who belongs nowhere or
  whose 所属 could not be read (Codex review). What it decides on the screen: the 案件・プロジェクト's name (the home department's
  kind, none → the company's), 「新しい〇〇にする」's default place (`bundlePlacesOf`, on the same `request` answer: the home department; `loading` (also departments that could not be read) →
  「あなたの部署を確かめています…」 and ［作る］ waits; none / unreadable → 「選んでください」, ［作る］ waits for a choice; 全社
  is a choice only in a company known to have no department — `company`, never a failed read: Codex review), where the list's one line shows a task asked of someone
  (`askPlaceOf`: the home department; `loading` → asked to try again; none / unreadable → 「見せる部署」 in the line, never
  全社; a company with no department at all → no folder, the company itself — known, not 所属 unread), the 「よく使う場所」 the company gives and whose Skills the AI lists. The department sent with a turn is the work's
  clue only (`workDepartmentClue`: the department holding the file open in the middle), none otherwise. Tests:
  `src/features/workspace/affiliation.test.ts`, `src/features/tasks/model.test.ts`.
- **Whose AI instruction texts a consultation gets** (owner decision 2026-12-12, as the company key decides):
  `instructionDepartments(affiliation, departments, clue)` — the work's clue (the department the app sends with the turn:
  today the tab, later the 案件's or record's) when the member belongs to it; else **every** department they belong to,
  in the company's order; one department → always it; not read → `unknown`: no department's text, the company's only,
  never 全社 in its place. Main reads 所属 per turn (`services/my-affiliation.ts` `createMyAffiliationReader`: the last
  answer of this app run for the same member and company when the server cannot be reached — for the screen only: the
  chat asks `{ kept: false }`, so a department's texts come only from a 所属 the server confirmed now; a read begun
  under another sign-in answers `unreadable`, security review 2026-12-13 #15) and the shelf hands those
  departments' texts and rules (`features/chat/server-config.ts` `shelfTurn`, `skill-shelf/store.ts` `turn`). A company
  with the shared folder loads its instruction files from disk as before. Tests: `server/tests/unit/affiliation-core.test.ts`,
  `client/tests/skill-shelf.test.ts` 「the department instruction texts follow 所属…」 — mutation-checked.
- **App** `companySetup:myAffiliation(companyId)` → `MyAffiliationAnswer` (`known` + the answer, or `unreadable`:
  offline, an error, an older server, a malformed answer — `myAffiliationOf`, `services/my-affiliation.ts`); the screen adds `loading` itself. One
  request instead of `companySetup:myDepartments`' one per department (kept for the released screen).
- Tests: `server/tests/unit/affiliation-core.test.ts`, `tests/integration/affiliation.test.ts` (company order, none →
  no home also for an owner, another company never counts, a removal moves it), permission-matrix row,
  `client/tests/affiliation-read.test.ts` (strict read) — mutation-checked.

## Admin console

「詳しい設定 › 仕事の進め方」 `/companies/[id]/advanced/work` and 「会社の暦」 `/advanced/calendar` (owner/admin;
管理画面の見直し 2-3, `admin/src/components/advanced/task-settings-page.tsx`; the old `/task-list` redirects;
who belongs to a department — 所属, 不在と代わりの人 — is on 「部署」, for department managers too):
plain questions in Japanese, no builder words (型・プラグイン・つなぎ先). 仕事の進め方 opens with the
records switch 「記録とやることの一覧を使う」 (`records.md` "Off per company"). Owners/admins answer the
company questions (one save for all, with a sticky bar; 「人に頼んだとき、相手が「引き受ける」を押すまで待ちますか？」 is one
checkbox per automatic case; the reply card shows today's example
due date from `replyTarget`); everyone on the page sees who belongs to each department and gets
「所属する人を変える」 where the server says `canEdit`; there, each member also gets
「不在・代わりの人」 (their absences, the delegate, add / remove; `/absences` with `userId`). Managers set membership here rather than in
the desktop app: the admin console already serves managers (permissions, private folders), so it
was the smaller change. The card and the dialog say that in a new department only the people
who belong edit; a 409 `OUTDATED_CLIENTS` opens the outdated-app dialog (「それでも保存する」 for
owners/admins). Creating a department (「部署を追加」, `department-form-dialog.tsx`
`NEW_DEPARTMENT_ACCESS_TEXT`) says in one line who reads, who edits, that nobody belongs yet,
and that secrets go into a private folder inside the department; right after creating, the
page opens 「所属する人を変える」 for it. Tests: `admin/tests/task-list.test.tsx`,
`admin/tests/pages.test.tsx` (部署).

## Tests

`server/tests/integration/task-settings.test.ts` (roles, manager only in their own department,
cross-company, leaver), `department-member-writing.test.ts` (a new department: who belongs
writes, anyone else is refused at push and by `/me/write-access`, everyone reads; adding /
removing changes it behind the outdated-app guard; an older department is unchanged; another
company's department or membership never counts), `tests/unit/task-settings-core.test.ts` (holidays 2026–2030, every
`replyTarget` case), `tests/unit/company-data.test.ts` (handle isolation), permission-matrix rows
and `CROSS` rows for both member routes, admin contract.
