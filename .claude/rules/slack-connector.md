---
paths:
  - "server/src/services/slack-client.ts"
  - "server/src/services/slack-connector.ts"
  - "server/src/services/slack-events.ts"
  - "server/src/services/slack-notices.ts"
  - "server/src/services/slack-chat.ts"
  - "server/src/services/slack-names.ts"
  - "server/src/services/slack-writing.ts"
  - "server/src/routes/slack.ts"
  - "server/src/routes/slack-connection.ts"
  - "shared/core/slack.ts"
  - "shared/types/slack.ts"
  - "server/src/ports/slack.ts"
  - "server/src/adapters/sqlite/slack.ts"
  - "server/src/adapters/hmac.ts"
  - "server/src/db/schema/slack.ts"
  - "server/tests/fakes/slack/**"
  - "server/tests/integration/slack-connector.test.ts"
  - "server/tests/integration/slack-notices.test.ts"
  - "server/tests/integration/slack-wiring.test.ts"
  - "admin/src/app/companies/*/integrations/slack.tsx"
  - "client/src/features/settings/components/SlackSection.tsx"
  - "client/src/features/settings/hooks/useSlack.ts"
  - "client/shared/slack.ts"
  - "client/tests/slack-connect.test.ts"
  - "client/electron/features/slack/**"
---

# The Slack connection (stage 3, lane A: A2 / A3)

Slack is a core connector serving the `chat` role (`connector-roles.md`). Two permissions (plan
§5-6): reading a member's DMs and mentions (and replying as them) uses **that member's own user
grant** (`member-oauth.md`, provider `slack`); **notice DMs are sent by the company's bot**. Each
company creates its own internal Slack app in its own workspace. Spec: 統合版 §6-3, §7-1.

**Wiring (A3)**: `composition/connectors.ts` `wireConnectorsLane` builds the client, the
connector (registered with member-oauth and, from the declaration `BUILTIN_CONNECTORS.slack` in
`shared/core/builtin-connectors.ts`, as the `chat` role's connector), the events receiver and the
notice DMs, and 「つないでいるサービス」 with Slack's switch (its app's `enabled`, the operator's stop
file naming `slack` or `*`). `slackSchema` is in `db/index.ts` below the lane A marker. Routes:
`routes/slack-connection.ts` (`slackRoute` at `/api/companies/:companyId`, `slackEventsRoute` at
`/api/slack`), listed in `auth-guards.test.ts` `PUBLIC_ENDPOINTS` (events) and the permission
matrix. Lane B consumes the signals (`services.onSlackSignal` → the inbox, `inbox.md`).

## Storage (`db/schema/slack.ts`, `ports/slack.ts`, `adapters/sqlite/slack.ts`; every statement binds the company)

- `slack_apps` (one per company): workspace `team_id` (`T…`), `client_id`, the **client secret,
  signing secret and bot token sealed** (vault purpose `acb-slack-app`, id `client-secret` /
  `signing-secret` / `bot-token`, bound to the company: `slackAppSealContext`), client secret's
  last 4, the bot's user id, `enabled`.
- `slack_accounts`: which Slack user signed in with which address (written in `identify`). It
  serves only together with an **active grant whose account is that address**, so a row left by
  a refused sign-in serves nobody.
- `slack_events_seen`: event ids (Slack retries), kept a day. `slack_history`: app changes (JSON,
  no secret). Grants and pending starts: `connector_grants` / `oauth_pending` (`slack`).
- **No message body is stored anywhere** (test: a marked text is in no table, signal or log).

## `slack-client.ts`: the one place that talks to Slack (`slack.com`, through the `UpstreamClient`)

`exchangeCode` (`oauth.v2.access`, client secret; the PKCE verifier is not sent), `identify`
(`auth.test` + `users.info`: workspace, user, address), `revoke` (`auth.revoke`), `userCall`
(member's token: operator stop (`slack` or `*`) → app present → on → vault → member → grant
active → scope granted → call), `botCall` (switches → bot token), `verifySignature`. Slack's
`{ ok: false, error }` → `refused` with the short `slackError` only. No retries; a write lost
after sending is `unknown` (never re-sent). One AI-action-log line per call (`record`), never
content. **Token rotation must be off** in the company's Slack app: the member's `xoxp-` token
does not expire and is what the vault keeps in the refresh token's place; an answer with a
`refresh_token` is refused (`token-rotation-on`).

Features (`shared/core/slack.ts` `SLACK_FEATURES`) → user scopes (always with `users:read`,
`users:read.email`): `read` 自分あての DM とメンションを読む = `im:history`, `mpim:history`,
`channels:history`, `groups:history`; `reply` 返事を送る = `chat:write`; `notices` 大事な知らせを DM で
受け取る = none more (the bot sends; on with any grant until the member turns it off); `own_history`
自分が送ったメッセージを探す（書き方のため） = `search:read` (2026-12-03, `writing-style.md` "Slack's history read": asked
only from the writing check, never at the first connection). A feature counts only when all its scopes are granted
(`slackFeaturesOf`). **`MySlack.features` / `featuresOff` / `seen` list only `SLACK_LISTED_FEATURES`** (read, reply,
notices): a released app prints each listed feature by its own table and would show 「undefined」; `own_history` is
`MySlack.ownHistory { granted, on }` (additive).

**What a member's token may call is decided by the method** (`USER_METHODS`: `conversations.history` /
`conversations.replies` → the `read` scopes, `chat.postMessage` → `chat:write`, `users.info` → `users:read`,
`search.messages` → `search:read`): the scope the caller names must be one of its method's, else `bad-method` and nothing
is sent (the token carries every scope granted; a caller could otherwise label a search `users:read` — Codex design
review 2026-12-03). `search.messages` also needs `own_history` not off (`feature-off`) and passes `ownSearchProblem`
(`bad-search`), and is paced (`SEARCH_LIMITS`; Slack's 429 `Retry-After` is kept for the workspace). A 429 result carries
`retryAfterSeconds`.

## `slack-connector.ts`

- Registers Slack with member-oauth. The sign-in URL (`/oauth/v2/authorize`) carries `client_id`,
  `user_scope` (no bot `scope`), `redirect_uri` (`/api/oauth/slack/callback`), `state` and
  `team` (the company's workspace). `identify` refuses **another workspace even with the same
  address** (the token is revoked, nothing stored); member-oauth then requires the address to be
  the member's own ACB email.
- Routes (`routes/slack-connection.ts`, shapes `shared/types/slack.ts`): owner/admin `GET /slack`,
  `PUT /slack/app`, `PUT /slack/enabled`, `DELETE /slack/grants/:userId`; any member
  `GET /me/slack`, `POST /me/slack/connect { features }`, `PUT /me/slack/features { feature, on }`
  (`features_off`, `member-oauth.md`; 409 `SLACK_NOT_CONNECTED` / `SLACK_FEATURE_NOT_GRANTED`),
  `PUT /me/slack/seen` (「仕事の道具をつなぐ」 showed Slack: `SLACK_SETUP_FEATURES` marked seen,
  `MySlack.seen`; google-connector.md "One consent"), `DELETE /me/slack`. Errors other than the
  role check are Japanese.
- Owner/admin: `adminView`, `saveApp { teamId, clientId, clientSecret?, signingSecret?,
  botToken? }` (secrets required the first time, kept when left out; a bot token is checked
  with `auth.test` and must be of the app's workspace, else `BOT_TOKEN_REJECTED`, nothing saved;
  another workspace or client id ends every grant `revoked` `app-changed`; no vault → 503
  `BROKER_OFF`), `setEnabled`, `stopGrant` (revoked at Slack too). Member: `my`, `connect
  { features }`, `disconnect`.
- `roleConnector()`: Slack serving `chat` (receive, reply), usable while the app is set up, on,
  the vault on and no operator stop (A3 registers it with `connector-roles`).
- `sendNoticeDm(companyId, userId, text)`: only to a current member with an active grant whose
  `notices` is not off (`feature-off`), to the Slack user remembered for the grant's address, by
  the company's bot (`conversations.open`, `chat.postMessage`); the text is never stored or logged.

## Threads and replies (A4, `services/slack-chat.ts`: the `chat` role's implementation)

Registered in `wireConnectorsLane` (`roleProviders.provide('slack', …)`). `thread`: only with
`read` granted and not off; `conversations.replies` (the history scope of the channel kind), the
newest 30, each ≤ 8,000 characters, names through the cached lookup ("Names" below; ≤ 10 users per
thread: the authors first, then the people mentioned), `mine` = the Slack user remembered for the
grant's address. **The text is made plain** (`slackPlainText`, owner FB 2026-11-04): `<@U…>` →
`@<name>` (else its label, else 「@Slack の人」), `<#C…|x>` → `#x`, `<!channel>` / `<!here>` /
`<!everyone>` → `@channel` / `@here` / `@everyone`, other `<!…|label>` and `<url|label>` → the
label, `<url>` → the url, then `&lt;` `&gt;` `&amp;` undone. It is text, never markup: the app's
元のスレッド draws it as text and only Slack's `*bold*` as bold (`client/shared/threads.ts`
`chatTextRuns`, `RecordThreadPanel` `ChatText`; `src/features/threads/chat-text.test.ts` with an
injection attempt). The AI reads the same plain text. `reply`: only with `reply` granted and not off;
`chat.postMessage { channel, thread_ts, text }` (≤ 4,000), a write: never re-sent. Nothing stored
or logged (`outbound-mail.md` "Replies").

**`@name` in a reply becomes a mention** (owner FB 2026-12-02: the AI writes `@name` as it reads it,
and Slack showed it as plain text). Right before the post, `reply` turns the approved text's
`@<name>` into `<@U…>` (`slackMentionsOf`) only when sure: the thread read again
(`conversations.replies`, operation `conversations.replies.mentions`, only while `read` is granted
and on), everyone in it (authors, then the people mentioned: `peopleIn`, the reading side's set)
with **every name Slack holds for them** — display name, real name and handle (`namesOf`, "Names")
plus the `user_profile` Slack puts on each author's messages (`profileNamesIn`; Slack's data, not the
sender's text — a mention's label `<@U…|name>` is written by the sender and never names anyone:
Codex review 2026-12-03) (owner report 2026-12-03: in a Slack Connect channel the guests of the other workspace
had no name from `users.info`, so nothing at all was converted and `@name` went as text). A thread
longer than one read, more than 30 people or anyone still without a name → nothing converted. A
name converts only when it is the longest name written there, held by one person (across all the
names of everyone: a handle that is someone else's display name is ambiguous, stays text), no
shorter name of someone else also ends there (`@佐藤さん` with a colleague 佐藤 and a guest named
「佐藤さん」, or 「佐藤 (営業)」: either could be meant → text; independent review 2026-12-03), and ends there (end, space, punctuation or a Japanese honorific さん / 様 / … then no more
of a name; not `@佐藤次郎` or `@佐藤君子` for 佐藤, not `@ando_koki` for ando; an ambiguous longer name is never replaced by a
shorter one) and the next word is not the rest of someone else's name (`@Ken Tanaka`, `@佐藤 花子さん`:
a capitalised word, or a word with an honorific); never inside code, `<…>` markup, links or
addresses, never `@channel` / `@here` / `@everyone`; **nothing at all** when a `<` or `>` is left
outside those (a mention's `>` must never close markup the member approved as text, `<!channel|@佐藤`). Waited for at most `SLACK_MENTION_LOOKUP_MS` (5 s), else the text goes as written (escaped).
The draft's canonical text and hash stay what the member approved (the conversion is a
deterministic encoding of it at send time; Slack shows `<@U…>` as `@<name>`); nothing is stored.

**What ACB posts is never Slack's markup** (independent review 2026-12-02): the approved text goes
through `slackEscape` (`&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`), so no `<…>` of it is active —
`<!channel>` / `<!here>` / `<!everyone>`, `<!subteam^…>`, `<@U…>`, `<#C…>`, `<!date^…>`,
`<url|label>` show as typed. It is the inverse of `slackPlainText`'s last step: the other side's
`&lt;!channel&gt;` read as `<!channel>` and quoted goes back escaped. Plain URLs stay linked by
Slack and `*bold*` / `_italic_` / `` `code` `` drawn (none of the three characters); `link_names` and
`parse` are not sent (a plain `@channel` stays text). The length check and the draft's hash are on
the approved text; the escape is applied at the post only (and the text posted, escaped and with
mentions, over Slack's 40,000 is not sent: `bad-text`, never cut by Slack). The notice DM (`sendNoticeDm`) escapes
its text the same way, after the cut. The mentions above are decided on the approved text and
`slackMentionsOf` escapes every other part of it: a reply's only markup is the `<@U…>` ACB made
(with the escape, the "nothing when a `<` or `>` is left" rule is a second guard, kept).

## The member's own messages (`services/slack-writing.ts`, `writing-style.md`)

The `chat` serving declares `sent_samples`: for 「わたしの書き方に合わせる」 the member's own newest Slack messages are read,
with the `read` scopes (no `*:read`), from the DMs and threads the inbox took in for them, and handed to their PC — or, with
`own_history`, one fixed search of their own messages of the last 92 days (`history`, `writing-style.md`); 身内 / よそ by the authors' workspace; a reply ACB posted for them (its `(channel, ts)`, or around a
send whose ts is not known: `services/acb-sends.ts`) is never one. Nothing stored or logged. The thread read marks each message
`external` (another workspace than the app's `team_id`) for the summary key.

## Names (`services/slack-names.ts`)

`nameOf(companyId, slackUserId, asMember)`: `users.info` with the member's token (`users:read`
comes with every grant), else the company's bot; the display name, else the real name, else the
handle (≤ 100, one line). `factsOf` / `cachedFacts`: the same answer's `team_id` and `is_bot` (a DM's
other side for the writing style's history read), kept with the names. `namesOf`: all three (the shown one first), for a reply's `@name`.
**Kept in memory only, a day per company + Slack user** (≤ 5,000 users, oldest out; a failed lookup
is not kept): only the names, never a text, address or anything else of the profile. A thread's
author whom `users.info` does not answer (a Slack Connect guest) is shown by the `user_profile` on
their message (`slack-chat.ts`). Built once in `wireConnectorsLane` and shared by the events and `slack-chat.ts`.

## Notice DMs (大事な知らせを Slack の DM で, E-26; `services/slack-notices.ts`)

The notices service's `outside` hook (`notifications.md`, bound in `composition.ts`) hands every
notice it just wrote (engine changes and the server clock's) to `slackNotices.outside` (fire and
forget). A DM is sent only when the notice's record **now waits for that member** —「あなたの番」,
the same rule as `/records/my-turn`: a request type, not final, not an AI turn, `next_actor`
(else `assignee`) is the member or the absentee a delegate's copy is for — one per member and
record, at most 20 per batch. So: handed a task / an approval request / 受けられない back to the
requester / a wait that is over (`wait_over` → the assignee) → a DM; results, due changes and
overdue told to a requester → the bell only. Like the Mac notification it does not follow the
bell's kind switches (being handed a task is the bell's `others`, off by default); the member's
switch is `notices`. The text (`noticeDmText`) is 「ACB：あなたの番です。「<title>」」 (+ 「（不在の人の
代わりとして）」) and 「ACB のアプリで開いてください。」 — **the title only**, never a field, note or
body. Failures are logged as reason codes only (the usual "no grant / off" quietly).

## Events (`routes/slack.ts` `createSlackRoute`, `services/slack-events.ts`)

`POST /api/slack/events/:companyId` (public; **the URL never changes**: each company registers
it). Order: company id shape → **signature** `v0=` HMAC-SHA256 of `v0:<ts>:<raw body>` with
**that company's** signing secret, within 5 minutes (unsigned, wrong secret, stale, changed body,
unknown company → the same empty 401) → JSON → `url_verification` (answer the challenge) → the
envelope's `team_id` must be the company's (else ignored) → app on, operator stop, vault (a stop
answers 200 and drops: Slack would retry otherwise) → event id once → signals. Body ≤ 1 MB, read only up to
that (`bodyLimit`, also a chunked body without a length: 413 — audit #10). In front of it (`app.ts`), before
the body is read: the webhook intake's per-client-address limit (`webhooks.md` "The address limit", its own
buckets, failures counted per address and company: `slackEventsFailureScope`; no request cap per address,
`SLACK_EVENTS_REQUESTS_PER_MINUTE`: Slack sends every workspace's events from the same addresses). Tests:
`slack-connector.test.ts` 「…reads no more than its limit」, `tests/security/sign-in-address.test.ts` (the limit).

A **signal** (`SlackSignal`: member, kind `dm` / `mention` / `own`, channel, ts, thread,
sender's Slack id, **the sender's display name** (`senderName`: "Names", looked up with the
receiving member's token and waited for at most 1.5 s — `SLACK_SENDER_NAME_WAIT_MS` — then null),
`external` for Slack Connect or a sender of another workspace) goes to `onSignal` (B2). The text is
read only in memory: `<@U…>` mentions. DMs go to the event's `authorizations` (non-bot, same
workspace); mentions to the mentioned users. **An @channel / @here / @everyone alone is not taken
in** (owner decision 2026-11-04: Slack lists one authorization per event, so it reached one member
at random); one that also names the member, or in their DM, comes as that mention / DM. The member's **own** message in a DM or a thread reply is a signal `own` for them
(their reply: the inbox ends what it answered, B4), with `mentions` — whom it names: Slack user ids (herself left out),
`!subteam:<id>` for a user group, `!here` / `!channel` / `!everyone` — ids and fixed words only, so the inbox tells a
reply to the one who wrote from a message to someone else (`inbox.md` "Written to the one who wrote"). Signals go to the listeners registered with
`services.onSlackSignal` (lane B's 来た連絡). Left out: bots (`bot_id`), edits and other subtypes,
the sender themselves (except `own` above),
members without an active grant that reads (`read` granted and not in `features_off`), members
whose own 受信を読む is off (`readsIncoming`: within the company's; `tasks.md` "Each member's
switches"), or no longer members. Taking broadcasts in for every member later needs
`apps.event.authorizations.list`, which takes an **app-level token** (`xapp-`,
`authorizations:read`) — a third secret the admin would register — and one call per broadcast
(paged).

## Screens

- Admin 「つなぎ先」→「Slack」 (`admin/src/app/companies/[id]/integrations/slack.tsx`, owners /
  admins; `slackApi` in `admin/src/lib/api.ts`, pinned by `admin-contract.test.ts`): ワークスペースの
  ID, クライアント ID / シークレット, 署名のシークレット, ボットの鍵 (password fields, sent once and
  emptied, never shown; left empty = kept), 「Slack の設定を保存」, 「オンにする / オフにする」, the
  戻り先 and the fixed 知らせの届け先 with 「コピー」, the note that Token Rotation stays off, the
  practice / operator / vault notices, 「メンバーの許可」 with 「止める」 (confirmation). Test:
  `admin/tests/integrations.test.tsx` 「つなぎ先 → Slack」.
- App 設定 →「Slack」 (after 「Google」 in 「つないでいるサービス」: `SlackSection.tsx`, `hooks/useSlack.ts`,
  ports `SlackReads` / `SlackOutbound` in `features/settings/api.ts`; words and the view in
  `client/shared/slack.ts`). Main: `client/electron/features/slack/ipc.ts` (registered under
  lane A in `main.ts`) — `slack:status`, `slack:connect(companyId, features)`,
  `slack:disconnect`, `slack:setFeature(companyId, feature, on)`; the session stays in main;
  answers are the server's `MySlack` or a sentence built from the status and codes only
  (`slackErrorText`); `slack:connect` opens the sign-in URL in the system browser only when it is
  `https://slack.com/oauth/v2/authorize` (or the practice Slack on `127.0.0.1` / `localhost` /
  `[::1]`, same path: `isSlackSignInUrl`) and never returns it. Shows what is allowed,
  「Slack で許可」 (read + notices), 「返事を送る許可も足す」, the checkbox 「「あなたの番」になったら
  Slack の DM で知らせてもらう」 (`notices`), 「許可をやめる」 (confirmation), the browser wait (3 s,
  2 min) like Google. Test: `client/tests/slack-connect.test.ts` (exactly the server's URL opened
  and never answered; lookalike hosts / other schemes / paths never opened; refusals as
  sentences from codes; the switch sends `{ feature, on }` to the member's own permission).

## Opening a message in the Slack app (owner FB 2026-12-02)

「Slack で開く」 on a 来た連絡 went to the browser, which then handed over to the app. The declaration
`BUILTIN_CONNECTORS.slack.appLink` (`shared/core/slack.ts` `slackAppLink` / `isSlackAppLink`) makes
`slack://user?team=<T…>&id=<sender U…>` for a DM (`D…`; "a direct message with a user", the sender from
`from_address` — unknown → the web link) and `slack://channel?team=<T…>&id=<channel>` for any other conversation —
Slack documents only conversations (docs.slack.dev "Deep linking into Slack"; no documented form names a message), so a **thread reply** (`thread_ref` ts ≠ `source_ref` ts) keeps the web
permalink, whose page lands on the message. The workspace is `MySlack.teamId` (`GET /me/slack`: the company app's
`team_id` while the connector can be used — `available`; off, stopped, no vault or not set up → null; not a secret), read
by main's record card (`record-views` `appLinkSpaces`) and **kept** `APP_LINK_SPACE_TTL_MS` (10 min) per server, session
and company (another sign-in clears it; a failed read is not kept; an older read never replaces a newer one), so a card
open is not one more request — chosen staleness: for up to 10 minutes after the admin turns Slack off a card may still
offer the app link. The screen tries the app link first and opens the web page when main refuses it (no Slack app here,
`ipc-and-main-process.md`) — never both. **「ブラウザで開く」** (owner decision 2026-12-02): when the button opens the
app, the card's one 「…」 (その他の操作, beside ［取り込まない］; shown alone once settled) opens the web permalink alone — for an
app that opens another workspace or is not signed in (`RecordDetails.tsx` `IncomingActions`; generic words, no service
name; a card of a feature turned off, 見るだけ, has no 「…」 and so no such item). An older server (no `teamId`) or a malformed id →
the web link only. Tests: `client/tests/record-details.test.ts` (「…app link only with a well-formed workspace…」),
`src/features/records/openOutside.test.ts`, `ipc-app.test.ts`, `connector-app-links.test.ts` (every declaration: no
web scheme, no near variant of its links), `record-card-app-link.test.ts` (the kept workspace id), `tests/ui/record-card.spec.ts`
(「ブラウザで開く」), `slack-connector.test.ts` (each company's own workspace; none while off).

## Practice Slack (staging)

`ACB_FAKE_SLACK_URL` (`lib/config.ts` `practiceUpstreamsFrom`, same gates as `ACB_FAKE_GOOGLE_URL`;
per service) redirects `slack.com` to the fake (`pnpm fake:slack`, `tests/fakes/slack/serve.ts`,
127.0.0.1:4012; `FAKE_SLACK_MEMBER_EMAIL` adds a user with your ACB address; it prints the app
values to register). On: the sign-in URL is the fake's origin; only practice values are saved
(`fake-slack-secret-`, `fake-slack-signing-`, `xoxb-fake-`; else 400 `REAL_KEY_ON_PRACTICE`) or
sent (a bearer token not `xoxp-fake-` / `xoxb-fake-` → `practice-real-secret` in
`adapters/upstream-practice.ts`; a client secret saved before the redirect was on is not sent at
the exchange); the admin view and `MySlack` say `practice`.

## Tests

`server/tests/integration/slack-connector.test.ts` against `tests/fakes/slack/fake-slack.ts`
(practice values only: `fake-slack-secret-`, `fake-slack-signing-`, `xoxp-fake-`, `xoxb-fake-`):
grant only for one's own address in the company's workspace (another account / workspace /
rotation → nothing, token revoked), scope per feature, admin-only management, every stop from
the next call (admin, switch, operator, 「許可をやめる」, stop-all, removed member), never crossing
companies (grants, admins, signatures, workspaces, Slack accounts, bot), the signature rules, what
becomes a signal, **no secret or message text in any table, answer or log**. Mutation-checked:
signature, freshness, workspace check (events and sign-in), event-once, grant status, `read`
feature, sender skip, bot skip, switches, membership, scope, rotation refusal, bot workspace,
admin role; broadcasts dropped while mentions / DMs stay, the sender's name on the signal (never
the text), the names' day (renamed after a day, never across companies), the thread's plain text
(mentions by name, labels, escapes undone), a reply's `@name` → `<@U…>` (exact / unknown / ambiguous /
partial / honorific / the rest of another name / code / links / broadcasts / an unclosed `<`, 読む off,
a nameless person, `has_more`, more than 30 people, the lookup's wait; a Slack Connect thread whose
guests `users.info` does not answer, by display name, real name or handle, a guest's name held by two,
a mention's label never a name, a guest's 「佐藤さん」 beside a colleague 佐藤 — each mutation-checked). `tests/integration/threads.test.ts`: a mention by name through `createServices`;
a sent reply's `@name` posted as a mention while the draft's body and hash stay as approved.
What is posted is escaped (a reply: broadcasts, user groups, disguised links, the other side's
`&lt;!channel&gt;` quoted back, the member's own `<@U…>` beside a made mention, every fallback of the
mention lookup (nobody to mention, a lookup that fails or times out), a posted text over 40,000; URLs and `*bold*` kept; a notice DM's title, cut then escaped — mutation-checked at
each escape).
`server/tests/integration/slack-notices.test.ts` (real engine, notices and connector): a DM only
when the record now waits for the member, title only, not for results / final states / an AI turn,
the member's `notices` switch, no grant, Slack off — mutation-checked (the turn check, the final /
AI check, the switch). `server/tests/integration/slack-wiring.test.ts` (`createServices`, the fake
served on a port): the practice redirect and its refusals (mutation-checked), 「つないでいるサービス」
and the `chat` role, the events receiver's signature per company.
