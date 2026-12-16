---
paths:
  - "shared/core/connector-roles.ts"
  - "server/src/ports/connector-roles.ts"
  - "server/src/services/connector-roles.ts"
  - "server/tests/unit/connector-roles.test.ts"
  - "shared/core/builtin-connectors.ts"
  - "shared/types/core-connectors.ts"
  - "server/src/composition/connectors.ts"
  - "server/src/ports/mail.ts"
  - "server/src/ports/meeting-records.ts"
  - "server/src/services/connector-role-providers.ts"
  - "server/src/services/core-connectors.ts"
  - "server/src/routes/core-connectors.ts"
  - "server/tests/unit/connector-role-providers.test.ts"
  - "server/tests/unit/connector-boundary.test.ts"
  - "admin/src/app/companies/*/integrations/connected-services.tsx"
---

# The core roles (役目) and which connector serves them (stage 3)

The core app asks a core connector (Google Workspace, Microsoft 365, Slack) for a **role**, never
for a service by name. The four roles, their operations and optional capabilities live in one
place, `shared/core/connector-roles.ts` (`CONNECTOR_ROLES`): `calendar` 予定を読む・入れる (read, write — write: an event of ACB's own on the member's own calendar, `inbox.md` "A meeting time settled by her reply"),
`mail` メールを読む・送る (read, send; optional `sent_samples`), `meetings` 会議の記録を読む (read; optional `transcript`,
`attendees`), `chat` チャットの連絡を受け取る・返す (receive, reply; optional `sent_samples`). `sent_samples`
(本人が送った文を読む) is the member's own newest sent messages and a thread's 身内 / よそ for 「わたしの書き方に合わせる」
(`writing-style.md`: `ports/sent-samples.ts`, registered per connector id in `services/writing-samples.ts`); a reader may
also offer the optional `history` / `historyState` / `setHistory` (the member's own messages of the last months, with a
permission of its own: Slack's `own_history`). Drive is not a role: it is a
Google-specific capability a business plugin uses by name. A connector declares what it serves
(`RoleServing`; `roleServingProblems` refuses unknown roles, operations, capabilities, a role
twice); `services/connector-roles.ts` registers connectors (`RoleConnector`: id, servings,
`usable(companyId)` = set up, on, not operator-stopped; a throw counts as not usable) and
resolves with the pure `resolveRole`: the only usable connector serving the role (and
operation), else the admin's choice for the role among the usable ones
(`ConnectorRoleChoiceRepository`; asked once, only when two exist), else `choice-needed` — never
a guess; a chosen connector that is off is not replaced while two remain; a choice is per
company. An optional capability is asked (`hasRoleCapability`), never assumed. Wired in
`composition/connectors.ts` (`wireCoreConnectors`, called once from the Google block of
`composition.ts` before the core services that take the roles; it also returns `inboxSources`,
the Gmail `InboxSource` by connector id, which `wireInboxLane` registers); Slack (A3) is registered in
`wireConnectorsLane` (resolution is per call, so a later registration is in time), which also
builds 「つないでいるサービス」 with both connectors' switches.
Tests: `server/tests/unit/connector-roles.test.ts`.

## Built-in connectors (A1: Google, A3: Slack)

`shared/core/builtin-connectors.ts` (`BUILTIN_CONNECTORS`) declares the core connectors whose
code ships with ACB: id (= the role resolver's connector id and the operator stop file's name),
label, a sentence for the admin, the roles it serves (`RoleServing`) and its **own capabilities**
(not roles; Google: `drive`, which only a business plugin uses by name), and the **places a scheduled job's
deliverables may go** (`deliveryPlaces`, owner decision 2026-11-11: a job names `{ connector, kind, ref }`, never a
service's own field — Google: `drive_folder`, chosen by the responsible person; with its words, the AI routes and app
tools a run may use for it, and one sentence for the run; `jobs.md` "A deliverable place outside"), and its **desktop-app
link** (`appLink`, owner FB 2026-12-02; null when none): the app's scheme, its message pointers' prefix, where the member's
workspace id is read (`space: { path, field }` under `/api/companies/:id`), `forMessage` (the app link for a 来た連絡's
`source_ref` / `thread_ref`, or null → the web link) and `isAppLink` (exactly those links). The core asks it
(`appLinkConnectorOf`, `connectorAppLinkFor`, `isConnectorAppLink`), never a service by name; the external-open guard
lets through only such a link (`ipc-and-main-process.md`). Slack: `slack://user?team=&id=` (a DM) / `slack://channel?team=&id=` (`slack-connector.md`
"Opening a message in the Slack app"). The core answers
a place through `composition.ts` `deliveryPlaces` (the connector's own check of the chosen ref), never by importing
the connector. They are not packages in
`PLUGINS_DIR`, but are put in and taken out like one, through the connector's existing switches:
the company's on / off (Google: its client's `enabled`) and the operator's stop file
(`<PLUGINS_DIR>/stopped` naming `google` or `*`). Google stays where its code is (`google-*.ts`,
plan §5-2); it registers with `usable` = set up, on, vault on, not operator-stopped
(`googleConnector.usable`). Google serves `calendar` read + write, `mail` read + send (capability `sent_samples`: `google-writing.ts`), `meetings` read
(capabilities `transcript`, `attendees`). Slack serves `chat` receive + reply (capability `sent_samples`: `slack-writing.ts`; `slack-connector.md`;
usable = its app set up and on, vault on, not operator-stopped).

The admin's 「つないでいるサービス」 (`services/core-connectors.ts`, `routes/core-connectors.ts`,
owner / admin; members 403): `GET /api/companies/:id/connectors` (`CoreConnectorsView`: each
built-in connector with its status `not-configured` / `off` / `operator-stopped` / `on`, the
roles it serves, its own capabilities; each role with its usable candidates, the admin's choice
and who serves it now), `PUT /connectors/:connectorId/enabled { enabled }` (the connector's own
switch: Google's `setEnabled`, same checks and history), `PUT /connector-roles/:role
{ connectorId | null }` (`connectorRoles.choose`). (`/connector-roles/:role` rather than
`/connectors/roles/:role`: two patterns overlapping there made Hono's router fall back and stop
matching `/api/auth/**` — the permission matrix caught it.) The choice is stored behind the
company handle (`connector_role_choices`, `ConnectorRepository.roleChoice` / `setRoleChoice`,
one history line in `connector_history` with provider `roles`). Screen: admin 「つなぎ先」→
「つないでいるサービス」 (`connected-services.tsx`): each service with its state, what it does
(the roles' labels and its own capabilities), 「<名前> をオフにする / オンにする」; per role the
service that does it, a choice only when two could. No role / connector / plugin words on screen.

## Role providers: how the core services ask

`services/connector-role-providers.ts` (`createRoleProviders(resolver, implementations)`) gives
one provider-neutral port per role, resolving the connector **per call** and handing the call to
that connector's implementation (a connector wired later adds its own with `provide`): `calendar` (`ports/calendar.ts` `CalendarReader`), `calendarWriter` (`CalendarWriter`: create / remove / around, op `write`; no usable connector → `stopped`), `meetings`
(`ports/meeting-records.ts` `MeetingRecordsReader`, errors `MeetingReadFailed`), `mailReader`
(`ports/mail.ts` `MailReader`, incl. `getThread`), `mailSender` (`MailSender`, `send(…, { threadId })`),
`chatReader` / `chatSender` (`ports/chat.ts`, Slack: `slack-chat.ts`). No usable connector: the calendar
answers `stopped`, mail reading `stopped`, a send `not-sent` `no-connector` (and `senderAccount`
`unavailable`), meetings throw `not-sent` `no-connector`; two without the admin's choice:
`choice-needed` — nothing is called. Users: 「今日の予定」 (`calendar.md`), the minutes intake
(`minutes.md`), outbound mail (`outbound-mail.md`), and `services.mailReader` for the inbox
(lane B). Google's implementations: `google-calendar.ts`, `google-meetings.ts`, `google-mail.ts`.

**Boundary** (`tests/unit/connector-boundary.test.ts`): no service outside the `google-*.ts`
files imports a Google module (`services/google-*`, `shared/core/google*`,
`shared/types/google*`); a core service takes the role's port. (Member OAuth and Slack compare
emails with `sameEmail` from `shared/core/mail.ts`; the test's list of exceptions is empty today.) Tests: `tests/unit/connector-role-providers.test.ts`
(the one usable connector, none → nothing called, the admin's choice between two),
`tests/integration/google-inbox.test.ts` (「つないでいるサービス」, off serves no role from the
next call).
