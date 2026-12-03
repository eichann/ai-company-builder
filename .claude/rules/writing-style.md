---
paths:
  - "shared/core/writing-style.ts"
  - "shared/types/writing-style.ts"
  - "server/src/ports/sent-samples.ts"
  - "server/src/services/writing-samples.ts"
  - "server/src/services/google-writing.ts"
  - "server/src/services/slack-writing.ts"
  - "server/src/services/acb-sends.ts"
  - "server/src/routes/writing-samples.ts"
  - "server/tests/unit/writing-samples.test.ts"
  - "server/tests/unit/writing-style.test.ts"
  - "client/shared/writing-style.ts"
  - "client/electron/features/writing-style/**"
  - "client/tests/writing-style.test.ts"
  - "client/tests/writing-style-boundary.test.ts"
  - "client/src/features/settings/writingStyle.ts"
  - "client/src/features/settings/writingStyle.test.ts"
  - "client/src/features/settings/hooks/useWritingStyle.ts"
  - "client/src/features/settings/components/WritingStyleSection.tsx"
---

# 「返事の下書きを、わたしの書き方に合わせる」 (writing style, owner decision 2026-11-28)

When the member's AI drafts a reply, it is handed a short **summary of how the member writes** (書き方のまとめ): greeting,
closing, sentence length, politeness, frequent phrases, emoji, other habits — one shape for every tool
(`shared/core/writing-style.ts` `WritingStyle`). Made from the member's own newest sent messages (20 per tool), **kept only
on the member's PC**, never on the server, never handed to anyone else's AI or the company's.

## The core knows no tool

- A summary is kept per **connector id × audience** (身内 `inside` / よそ `outside`), at most one each (mail × 2, chat × 2
  today). An audience with fewer than `WRITING_STYLE_MIN_SAMPLES` (5) messages gets none; the **other audience of the same
  connector** stands in (`chooseWritingStyle`, `standIn`), never another connector's.
- The connector side is the optional **role capability** `sent_samples` (本人が送った文を読む) of the roles `mail` and `chat`
  (`shared/core/connector-roles.ts`, `connector-roles.md`): a connector declares it in its `RoleServing` and registers a
  `SentSamplesReader` (`server/src/ports/sent-samples.ts`) under its id — `recentSent` (the member's newest sent messages:
  text they wrote, time, 身内 / よそ) and `audienceOf` (a thread's other side). The core
  (`services/writing-samples.ts`) asks the role resolver which connector serves `mail` / `chat` now and uses its reader only
  when it declares the capability: another registered connector, one serving another company, one switched off or without
  the capability hands nothing.
- Gmail: `services/google-writing.ts` — the Sent label, **replies only** (`In-Reply-To` present, 2026-12-03: a new mail
  is often a script's report or an announcement — the owner's 「社内の人あて」 summary came from such mail; a reply is
  not proof a person wrote it, ticket systems still pass), a year back, at most `SENT_SAMPLES_LISTED_MAX` (100: two
  `listMessages` pages of 50) listed and `SENT_SAMPLES_FULL_READS_MAX` (30) read in full per making; the member's own words
  only (quoted conversation, a forwarded part, a signature and `>` lines cut: `ownWords`), machine / list mail and mail to
  nobody else left out; 身内 = every other address of the company's domains (`companyDomains`: the intake settings' and the
  members' own, never free mail; `inbox.internalDomains`). Only with the member's own 受信を読む (`gmail.readonly`, the
  `inbox` feature and both switches: the inbox source's `ready`, google-client's `scopeStop`) — **no new permission**.
- Slack: `services/slack-writing.ts` — **no new permission**: only the member's own 自分あての DM とメンションを読む (`read`:
  the `*:history` scopes, granted and not turned off) while their 受信を読む is on. That permission cannot list the member's
  conversations (`*:read`) or search (`search:read`), so the places read are the ones the inbox already took in for them:
  the newest of their chat pointers (`inbox_messages.source_ref` `slack:<channel>:<ts>`, reporter = the member;
  `InboxRepository.recentSourceRefs`, pointers only) — a DM (`D…`) by `conversations.history` (a year back, the newest
  100), any other place by that message's thread (`conversations.replies`); each place once, at most
  `SLACK_SAMPLES_READS_MAX` (12) calls per making. Kept: the member's own plain messages (no bot, no join / edit subtype),
  mentions as 「@Slack の人」 (no name looked up). 身内 / よそ = everyone else's workspace (`user_team` / `team`) is the
  company's Slack workspace or not (a Slack Connect guest is よそ; an Enterprise Grid colleague of another workspace too);
  a place where no one else's workspace shows, or someone's is not given, is left out (never guessed as 身内).
  A thread's other side: `slack-chat.ts` marks each message `external` from its team (`ChatMessage.external`; on the
  wire too since 2026-12-03 as the thread's 「（社外）」 mark, `outbound-mail.md` "Replies"), `audienceOf` says よそ when anyone is external, 身内 only when everyone is known to be of the workspace. A member
  who just connected has no pointers yet: Slack's summaries come once Slack's DMs and mentions have arrived.
- **ACB's own sends** (`services/acb-sends.ts`, 2026-12-03): a reply or mail the member confirmed with 「確かめて送る」 went
  out from their own account with the AI's words, and would make AI text "the member's style". Both readers leave out,
  from pointers only (`AcbSendsOf`, injected in `composition/connectors.ts`; `OutboundMailRepository.sendsBy`): every send
  row of the member (`outbound_sends.by_user`, never another member's) that is `sending`, `sent` or `unknown` — a `sent`
  settled by the person (「送られていた」) too — by its provider id (Gmail's message id; Slack's ts **in its channel**,
  from the record's `slack_thread`), and Gmail also any Message-ID starting `<acb.` (ACB's own). A send whose id is not
  known excludes the member's messages **in its place** (a reply's Gmail thread from the fixed content while the body is
  kept; the Slack channel) — any place when that is not known either — from 1 minute before it started to a day after
  (`sentByAcb`, owner decision D4: fewer samples, never a loop). The sends are read again after each Slack read and
  each Gmail list (a send made meanwhile is caught: Codex review 2026-12-03); more than 5,000 send rows in the look-back
  → every message is left out (`ACB_SENDS_UNKNOWN`), never a missed one. Not caught: AI text the member pasted elsewhere, or an
  automatic reply ACB never recorded.
- Test `client/tests/writing-style-boundary.test.ts`: the core files name no tool and import no connector module
  (self-tested).

## Slack's history read (自分が送ったメッセージを探す, owner decision 2026-12-03; design note v2 §5)

- **An optional permission, asked only of a member who turned the check on**: Slack's feature `own_history`
  (`SLACK_FEATURE_SCOPES.own_history = ['search:read']`, not in `SLACK_SETUP_FEATURES`). Offered under the check, from the
  label the server answered (`writingHistoryOffers`): 「<label> の過去3か月分から書き方を読むには、<label> の許可を1つ足します。
  ［<label> で許可を足す］」 and 「ACB がこの許可で行うのは「あなたが送ったメッセージを探す」ことだけです。読んだ文は、あなたが
  使っている AI に渡して書き方のまとめを作り、ACB はファイルにもサーバーにも残しません。」 (owner decision D6). The button is
  handed in by `ConnectToolsScreen` (the screen that knows the tools) only when the server's `MySlack.ownHistory` exists
  (an older server: never offered); it asks Slack for `own_history` alone (`useConnectTools.addSlackHistory`; the server
  adds what was already granted). **Declined, or refused by Slack because the company's Slack app has no `search:read`
  yet**: nothing is stored and today's way goes on (`SLACK_HISTORY_OPENED_TEXT` says so).
- **Its own on / off, for the account** (owner decision D7): `features_off` `own_history`; `PUT /me/writing-history { on }`
  (`writingSamples.setHistory` → each serving reader's `setHistory`) — the PC sends it when the check is turned on / off and
  on 「まとめをすべて消す」. An older app's check changes only its PC (it never calls the history route).
- **One fixed search, enforced in the one Slack client** (`slack-client.ts`, not by the caller): the method decides which
  scope it may use (`USER_METHODS`; a `search.messages` labelled `users:read` → `bad-method`, nothing sent), and
  `search.messages` needs `own_history` granted and not off and passes `ownSearchProblem`: exactly
  `from:<@that grant's Slack user> after:YYYY-MM-DD` (≤ 92 days back, not in the future) and only `query`, `sort=timestamp`,
  `sort_dir=desc`, `count` ≤ 100, `page` 1–20 (`bad-search`). Paced in memory: 12 a minute for the workspace, 40 a day
  per member (`SEARCH_LIMITS`, answered `rate-limited` with `retryAfterSeconds` before anything goes), and Slack's own
  429 blocks the workspace for its whole `Retry-After`.
- **The reader** (`slack-writing.ts` `history`, one at a time per member): today's `reading()` and `own_history` on (else
  `history-off`, nothing sent), one page; kept only a match whose `user` is the member's own Slack user, a plain message,
  not ACB's (`sentByAcb`), not a command / links or mentions only / mostly code (`notASample`), made sample-only plain
  (`slackSampleText`: `<@…>` → 「@Slack の人」, `<#…>` → 「#チャンネル」, a link → 「（リンク）」 — no label is kept: a
  mention's label, a channel's name and a link's text can name people or deals), cut at 1,000. 身内 / よそ by the
  conversation: `is_ext_shared` true → よそ; `is_org_shared` true → left out; a DM (`is_im` / `D…`) by the other member
  (`slack-names` `factsOf`: `users.info`'s `team_id` and `is_bot`, cached a day with the names, ≤ 10 new lookups a page;
  a bot, Slackbot or an unknown partner → left out); anything else only with both shared flags present and false; a
  flag not given → left out, never guessed. `place` = HMAC-SHA256(channel) with a key made at each start (16 hex; not a
  secret, just not the channel id).
- **Route** `GET …/me/writing-sources/:connectorId/history?after=&page=` (`WritingHistoryPage`, `no-store`): 409
  `WRITING_HISTORY_OFF` (only the history's permission missing or off) apart from 409 `WRITING_SOURCE_NOT_READABLE`, 429
  `WRITING_SOURCE_BUSY { retryAfterSeconds }` (+ `Retry-After`), 400 `WRITING_HISTORY_BAD`. `WritingSourceView.history`
  (`on` / `off` / `not-granted`, additive) says which a connector can do now.
- **On the PC** (`service.ts` `readHistory`): a source whose `history` is `on` is read page by page — at most
  `HISTORY_PAGES_MAX` (20) pages and `HISTORY_TIME_MS` (5 min); a 429 is waited in full when it fits, else the making uses
  what it has (「<label> が混み合っていたため、読めた分（N 件）でまとめました。」 / 「時間内に読めた分…」) — **every making reads
  the last 92 days from scratch** (owner decision D1; the previous summary is never the AI's input). The texts live only in
  that build's memory (never the kept file, a temp file or a log: counts only — `progress` for 「<label> のメッセージを読んで
  います（N / 約 M 件）」). The sign-in and the generation are checked before and after every page and right before each AI
  call; the check off, 「消す」 and a sign-out or another sign-in (`signedOut`, from main's auth wiring) abort the build
  (`stopBuild`: its paging, waits and an AI call already running) and nothing is saved.
  `WRITING_HISTORY_OFF` — on the first page or halfway — drops what was read and reads the newest as before; another
  409 / 404 drops the connector's summaries as before.
- **What the AI reads** (`shared/core/writing-style.ts`): `pickWritingSamples` per audience — the same text at most twice,
  at most 5 per conversation (newest kept), short / medium / long in proportion (at least one of each there is), spread
  over time, ≤ 40 messages and ≤ 16,000 characters, each cut at 600 — and `writingFacts` over the whole pool (count,
  median length, shares with emoji / 「！」 / line breaks / ending 「。」), handed as `facts`; the prompt bases length and
  emoji on them. Gmail goes through the same choice (mainly the duplicate rule).
- **Honest scope** (I3 / I4): the texts pass through the server's memory for one request and are sent to the AI the
  member uses (Claude Code / Codex / the API key's provider) to make the summary; ACB writes them to no file and keeps
  none on the server. What that provider, a CLI's own diagnostics, a crash dump or OS swap keep is outside ACB.

## Server (keeps nothing)

`GET /api/companies/:companyId/me/writing-sources` (`WritingSourcesView`: each connector serving a role with the capability
now, its label, whether the member's permission reads now) and `GET …/me/writing-sources/:connectorId/samples`
(`WritingSamplesView`, `no-store`; 404 `WRITING_SOURCE_NOT_FOUND`, 409 `WRITING_SOURCE_NOT_READABLE` — nothing read —,
503 `WRITING_SOURCE_UNAVAILABLE`). Session only (no AI route). Permission matrix rows; the connector id is in
`NOT_OBJECT_IDS` (the role resolver decides it per company). `ThreadView.writing` (`shared/types/threads.ts`, additive):
the key `{ connectorId, audience }` for a reply into that thread (`threads.ts` → `writingSamples.keyForThread`), null when
none fits. Nothing of a message is stored or logged (threads integration test greps every table and log line).

## The member's PC (`client/electron/features/writing-style/`)

- **Made by the member's own AI** (`summarize.ts`): `runOneShotText` with the member's agent and the registry's
  `tasks.writingStyle` (Claude Code `claude -p --model haiku` with no tools / settings / memory, Codex's text one-shot, the
  API key's `claude-haiku-5-5`); the messages of one audience as **one outside-text block** (`writingStyleInput`:
  `neutralizeOutsideText` per message, `wrapOutsideText`), the prompt says they are data; only the last `<writing_style>`
  JSON is taken and checked (`readWritingStyleAnswer` → `parseWritingStyle`: the three choices required, texts one line and
  cut — **a phrase is never cut**: one over `WRITING_PHRASE_MAX` (15 code points) is dropped, and so is one with a digit,
  「」『』 or a column-like token (`AD列`, `A列`) (`writingPhraseProblem`, owner decision D5; 「〜してください」 alone is never a
  reason) —, **anything personal dropped field by field** — an address, a phone number, a URL, a postal address, a name with an
  honorific or a title (山田部長); 皆様 / お客様 / ご担当者様 / 部長 / 仕様 stay — and so is a field that reads as an
  instruction (`findInstructionLikeText`) or names money or a secret (振込・口座・パスワード…): the summary is ACB's words
  to the drafting AI, so nothing of a message may pass as one). Then each AI-made phrase stays only when it occurs in at
  least two **different** messages of that audience (`phrasesSeenTwice`: NFC, spaces and punctuation ignored, identical
  texts counted once): one task's sentence is no habit. The prompt asks for short set phrases only, none with a task, a
  file, a column, a number or a product, and no task content in `notes`. Fewer task sentences pass; it is not a
  guarantee (「在庫を確認してください」 is short and may recur). Never while an administrator stopped the AI.
- **Kept** in `<userData>/writing-style/<userId>/<companyId>.json` (owner-only, atomic): `enabled`, the summaries, a note.
  Another account or company reads another file. **Bound to the sign-in** (`session`: the session's cookies array, new at
  every sign-in): a build or a status read that saw another sign-in meanwhile — also the same account signed in again,
  A → B → A — writes and answers nothing. Kept across a sign-out like the consultations' history (per account);
  「消す」 removes the file, and a build started before it saves nothing (`generation`; 「作り直す」 then starts a new
  one). Made again when older than a month or made another way than now (`method` ≠ `WRITING_STYLE_METHOD` (2): every
  automatic summary made before 2026-12-03 is made again once — owner decision D3; an older app that rewrites the file
  drops `method`, which only makes it once more) (`writingStyleStale`; looked at when a thread asks, at most every
  `REFRESH_RETRY_MS`), never over a summary the member corrected (`edited`; its phrases over 15 are dropped on read by the
  same parse). A connector no longer readable (409 / 404)
  loses its summaries; a passing failure (offline, 5xx, the AI not answering) keeps the ones there.
- **Used**: `inbox_read` (`features/inbox/tools.ts`, the AI's thread read before `mail_draft_create { interactionId }` —
  the inbox's triage and follow-up, a consultation about a 連絡) appends `writingStyleForAi` **after** the thread's
  outside-text block, as reference data, only while the member's check is on (`forTurn`, bound by `recordToolProviders`
  when the turn starts to the member and sign-in it is for: a later sign-in gets nothing through it).
  Not yet: a new mail (`mail_recipients` without a thread). A thread through a connector with no summary yet (a tool
  allowed after the check was turned on) makes the missing ones in the background (`build(…, full = false)`: a
  summary made within the month is not read or made again), at most every `REFRESH_RETRY_MS`; 「作り直す」 makes all. A summary the member removed with 「消す」 is remembered (`dismissed` in the file) and never made again by a thread read;
  「作り直す」 makes it again.
- IPC (main, the session stays there): `writingStyle:status` / `setEnabled` (on = build in the background) / `rebuild` /
  `update` (the member's correction, checked like the AI's) / `remove` (one, or all and the check off).

## The entry (renderer, `client/src/features/settings/`)

- **One optional check** 「返事の下書きを、わたしの書き方に合わせる」 on 「仕事の道具をつなぐ」 (`ConnectToolsScreen.tsx`: the
  first run's dialog and 設定 → 「サービスの一覧」; owner: no settings screen of its own), off until the member ticks it,
  shown while the company has a tool that could hand samples (`writingCheckOffered`). Its line names the tools by the
  labels the server answered (`writingCheckHint`), never in code. On but nothing readable → 「受信を読む」 is pointed to
  (`writingStatusLine`). A connection finished on the screen (`useConnectTools`' `onConnected`) makes them again while it is on.
- **The summaries, corrected where they are shown** (`WritingStyleSection.tsx`; owner: no editing box apart): each text
  field is `InlineText` (press the words → a field in the same place, Enter / leaving saves, Esc puts it back), each choice
  turns into its list in place; the phrases are one line with 「／」. A correction is checked here with the main process's
  rule (`withWritingText` → `parseWritingStyle`): what would be dropped (a name with an honorific, an address, money, an
  instruction) is refused with 「名前・連絡先・住所やお金の話、指示のような文は、まとめに入れられません。」 and nothing is
  sent; a phrase over 15 with 「言い回しは1つ15文字までです。」, one with a digit / 「」『』 / a column with
  「数字や「」『』、表の列のような言葉は、言い回しに入れられません。」. The member's own phrases are not checked against the
  messages (they are theirs). 「消す」 per summary; 「まとめをすべて消す」 (confirmation) removes the file and the check; 「作り直す」.
- Ports `WritingStyleReads` / `WritingStyleWrites` (`api.ts`), `hooks/useWritingStyle.ts` (loads from a callback ref,
  every 2 s while 「まとめています」). Words and rules: `writingStyle.ts`.

Tests: `server/tests/unit/writing-style.test.ts` (shape, personal details, stand-in, staleness),
`server/tests/unit/writing-samples.test.ts` "Slack's reader" (a place with no one else's workspace left out, each DM once and
the 12-call limit, a refused permission ends the making, よそ / 身内 / unknown for a thread, only the inbox's Slack pointers),
`server/tests/integration/threads.test.ts` (Slack: only the places the inbox took in, her own plain messages, a join / a
bot / another's words never, 身内 / よそ by workspace, a Slack Connect thread's key よそ, 受信を読む or 読む off → nothing
read), `client/src/features/settings/writingStyle.test.ts` (a correction that would be dropped is refused before sending;
the check's words), `client/tests/ui/connect-tools.spec.ts` (the check off until ticked; a field corrected in place, a name
refused with nothing sent, a choice in place, 「消す」),
`server/tests/unit/writing-samples.test.ts` (the role and capability only, readable before reading, Gmail's own words /
audience / machine mail / max, replies only, 100 listed / 30 read in full; ACB's sends — Gmail id, `<acb.` Message-ID,
the id-less window by thread or anywhere, Slack's ts in its channel and the id-less window; from the real repository: only
the member's own rows, `sending` / `sent` / `unknown`, 「送られていた」 without an id), `server/tests/unit/writing-style.test.ts`
(a phrase over 15 dropped not cut, digit / quote / column dropped, 「確認してください」 kept, the method's remake, an edited
one kept), `server/tests/integration/threads.test.ts` (the samples route end to end against the fake
Google: own words, 身内 / よそ, 受信を読む off → nothing sent to Google, the key on a mail thread, nothing kept, a new mail
never, the reply ACB sent never; Slack: the reply ACB posted never),
`client/tests/writing-style.test.ts` (outside text, the member's agent, per account and company, off / unreadable / AI
stopped, a sign-in during a build and A → B → A, a turn bound to its sign-in, deletion during a build, a passing failure,
instruction and money words dropped, corrections, deletion, a month later, after the block, a phrase seen once dropped,
the same text twice counted once, a summary without the method made again while an edited one stays),
`client/src/features/settings/writingStyle.test.ts` (a phrase over 15 / with content refused with its own words; the D6
words, the 3-month offer only while on and only for a connector that could, the progress line);
the history read: `server/tests/integration/slack-connector.test.ts` 「the search permission」 (asked only when added, never
listed for released apps, a re-consent keeps it; any other query / user / day / parameter, a search labelled with another
scope, another search method → nothing sent; off or not granted → nothing; the workspace's and the member's pace, Slack's
wait for everyone), `server/tests/unit/writing-samples.test.ts` 「Slack's history read」 (exactly one search, 92 days, hers
only, 身内 / よそ / left out by conversation and DM partner, ACB's posts, no names in a sample, off → nothing, 20 pages),
`server/tests/unit/writing-style.test.ts` (the choice and the counts), `server/tests/integration/threads.test.ts` (the route
end to end against the fake Slack's search: `no-store`, keys not channel ids, off for the account, 429 with Slack's wait, bad
input; the marks in no table or log), `client/tests/writing-style.test.ts` (pages and caps, nothing in the kept file or a
log, `WRITING_HISTORY_OFF` first or halfway → the newest only, a short wait honoured and a long one ends with what was read,
off / 「消す」 / another sign-in while reading → no further page, no AI call, the history off for the account) — guards
mutation-checked.
