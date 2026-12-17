---
paths:
  - "server/src/services/inbox.ts"
  - "server/src/routes/inbox.ts"
  - "server/src/routes/records-ai-inbox.ts"
  - "server/src/services/contact-threads.ts"
  - "server/tests/unit/contact-threads.test.ts"
  - "server/src/ports/inbox.ts"
  - "server/src/adapters/sqlite/inbox.ts"
  - "server/src/composition/inbox.ts"
  - "shared/core/intake-settings.ts"
  - "shared/core/notification-senders.ts"
  - "server/tests/unit/notification-senders.test.ts"
  - "shared/types/inbox.ts"
  - "server/src/db/schema/inbox.ts"
  - "server/tests/unit/inbox.test.ts"
  - "server/tests/unit/intake-core.test.ts"
  - "server/tests/unit/inbox-archive.test.ts"
  - "server/tests/integration/google-inbox-archive.test.ts"
  - "admin/src/components/advanced/intake-settings.tsx"
  - "client/electron/features/inbox/**"
  - "client/shared/contact-card.ts"
  - "client/src/features/inbox/contact*"
  - "client/src/features/inbox/components/ContactCard.tsx"
  - "client/tests/ui/contact-card.spec.ts"
  - "client/shared/ai-turn-steps/inbox-triage.ts"
  - "client/shared/ai-turn-steps/follow-up.ts"
  - "client/shared/ai-turn-steps/reply-check.ts"
---

# Incoming messages (来た連絡, stage 3, lane B: B2)

Owner decisions: 節目5 §11-20/28/30/35, spec §7 (統合版), 棚卸し §3-① / §5-2. **Noticing is the
server's job, judging the member's PC's.** Mail and chat messages are noticed on the server
through the core roles (`connector-roles.md`), never by a service name; the AI that judges one is
the owner's PC's AI turn (B4). **No body is ever stored** — ids, pointers, times, and on the
owner's own record the subject, the sender and the To / CC addresses (≤ 20 each).

## Receiving (`services/inbox.ts`)

- **One entry point**: `inbox.receive(companyId, reporterId, message)` (`IncomingMessage`,
  `shared/types/inbox.ts`): channel `email` | `chat`, `messageId` (RFC Message-ID; chat
  `<channel>:<ts>`), `references` (In-Reply-To / References; a chat thread's root), `sourceRef` /
  `threadRef` (the connector's opaque pointers), `occurredAt`, `subject`, `from` / `to` / `cc`
  (address, optional `memberId` when the connector knows it — Slack), `outgoing`, `bulk`,
  `automated`, `spam`. Slack (A3) calls it from its events; Gmail (A1) registers an
  `InboxSource` (`ports/inbox.ts`, `listSince`) with `inbox.registerSource(<connector id>)` and
  the server clock runs `inbox.pollCompany` — the inbox resolves the `mail` role's `read` and
  uses that connector's source (no role resolved → nothing read, the window stays). A malformed
  message is skipped (logged without content); never throws.
- **A message id once per company and channel** (`inbox_messages`): a second reporter gets
  `duplicate`. **One interaction per thread**: a message whose `references` hold a known message
  joins that interaction (`continued`) — unless it is the other side's message to someone else
  than the interaction's owner (an owner-only interaction takes it only when its owner was the
  reporter, in To or in CC; a members-only one only when someone on its list was — for any
  message; otherwise it is routed as new: never told to someone it did not reach).
  **The reporter's own message** (`outgoing: true`: their Sent mail, their own Slack message) joins
  only an interaction the reporter reads (owner FB #19): another member's sent mail never moves
  someone else's records — except a reply whose To / CC (of the sender's own Sent mail) names the
  record's owner: they did send it to her, so it counts in her own thread. Otherwise it is
  `skipped` with nothing written — not even its id.
  **Ours only from the connector** (audit B-M3, 2026-11-05): `outgoing` comes only from the
  member's own Sent label (Gmail), their own Slack message (the event's own user id) or a mail ACB
  sent — **never from a From header matching a member's address**. A message in someone's inbox
  whose From names a member (forwarded, spoofed) is neither ours nor theirs: `skipped`, nothing
  written, so it can never close a 返事のお願い, discard a draft or mark a message handled; the
  sender's own Sent copy, reported by that member, is still taken when it comes. Guard:
  `inbox.test.ts` "a mail that only claims a member's name …".
- **Routing a new message** (`shared/core/intake-settings.ts` `routeIncoming`, in this order):
  spam → nothing; internal (sender is a member, or of the company's domains — the settings'
  plus the members' own, never free mail; mail only — a colleague's Slack DM or mention is what
  chat intake is for) → nothing (`excludeInternal`); a member in To → **that
  member's own record** (`personal_owner`, 持ち主だけ: nobody else, owners and admins neither),
  the first member in To when several (`multipleTo: unsure` → 確認待ち), newsletters / automatic
  mail → `excluded` (`excludeBulk`: 「やることにしなかった一覧」); a shared address in To or CC
  → **the department's turn** (`unclaimed`, readers of its folder — never a private folder);
  a member only in CC → nothing (`ccOnly: unsure` → 確認待ち for that CC member when they
  reported it). **CC is never told when someone is in To.** Our own sent mail is not intake.
- **Notification mails of connected services** (owner FB #18, 2026-11-04: Gemini's meeting notes,
  calendar invitations, Slack's mention mails and HubSpot's notices became tasks a second time).
  The mail poll (`poll`, before `receive`; `receive` itself is unchanged) leaves out a mail whose
  From — or Sender, where the entry says so — is a connected service's notification sender
  (`shared/core/notification-senders.ts` `notificationServiceOf`: whole address, or `@domain` with
  its subdomains; never a bare domain, so a person at google.com is still taken in). Header facts
  only (the `format=metadata` read), never the body. Nothing is written (like spam: no record, not
  `excluded`); one log line per poll with counts by service (`google_meet=1 slack=2`), nothing of a
  message. Connected (`notifiersFor`, decided per poll):
  - built-in, listed in one place (`BUILTIN_NOTIFICATION_SENDERS`): Google Calendar —
    `calendar-notification@google.com` as From or Sender (an invitation comes From its organizer
    "via Google Calendar") — while the `calendar` role's `read` resolves to `google`; Gemini / Meet —
    `gemini-notes@`, `meetings-noreply@`, `meet-recordings-noreply@google.com` — while `meetings`
    resolves to `google`; Slack — `notification@slack.com`, `feedback@slack.com` (not
    `no-reply@slack.com`: sign-in and account mail) — while `chat`'s `receive` resolves to `slack`
    **and** the member's own Slack grant reads (active, 読む on, their 受信を読む on: composition's
    `connectorReadsFor`); without it the mail is how they hear of a mention, so it is taken in;
  - a connector plugin's declared `notification_senders` (`plugins.md`), while the company has it
    installed and on, its package unchanged and not stopped (`composition/inbox.ts`
    `pluginNotifiersOf`). HubSpot's addresses belong in its (private) package's declaration.
  A failing lookup leaves that service out: the mail is then taken in, never lost.
- The new interaction: title = subject (≤ 200, 「（件名なし）」 `INBOX_NO_SUBJECT` until the owner's AI
  names it: "The AI's judgement"), fields `occurred_at`, `channel`,
  `counterpart_text` (mail: 「name <address>」; chat: the sender's name only — Slack's `senderName`,
  `slack-connector.md` "Names" — else none, never a Slack id: the card's 「<name> から」), `source_ref`, `message_id`, `thread_ref`, `from_address`, `to_addresses`,
  `cc_addresses`, `assignee` / `next_actor` (the owner), `intake_reason`; the `counterpart` link
  when 名寄せ (`identity.md` `resolveAddress`, as the owner may see) finds exactly one person, else
  exactly one company. Created by the service writer as `INBOX_ACTOR` (`acb:inbox`, external)
  directly in its state (`state`); 届いた (the AI's turn) and やることにしなかった tell nobody
  (`quiet`, signal only); 確認待ち tells its owner (`intake_unsure`).
- **Each message keeps its pointer** (`inbox_messages.source_ref`, B4; null for rows from before
  it): pointers only, for later reads by message. `recentSourceRefs(reporter, channel, limit)` lists a member's own
  newest pointers (Slack's sent samples find the member's DMs and threads there: `writing-style.md`).
- **The member's own reply** (B4). Slack sends the member's own message in a DM or a thread as an
  `own` signal (`slack-events.ts`; `slackSignalMessage` makes it `outgoing`). Gmail (owner FB #19:
  a reply sent from the phone, or in Gmail itself): the poll also lists the member's **Sent** label in
  the same window (`googleMailInboxSource`: header facts only — Message-ID, In-Reply-To, References,
  To / CC, date; never the body), each as `outgoing`; one cap for both lists (the newest
  `INBOX_POLL_MAX`, a cut list's edge a gap like any), a message in both labels once (ours), seen
  ones `duplicate` by Message-ID. A Slack DM is seldom
  threaded: an outgoing chat message with no reference in a DM channel (`D…`) answers the newest
  incoming message of that DM within `DM_REPLY_WINDOW_MS` (3 days; `latestIncoming`), never
  another DM's or older, and only when the member reads it (owner-only: theirs; members-only: they
  are on the list). **Her own message with no reference ACB knows** (a Slack reply in a thread whose root never came
  in — a mention inside a thread —, a new mail in the same Gmail conversation): matched by its thread pointer
  (`threadRef` = the interaction's `thread_ref`: `slack:<channel>:<root>`, `gmail:<thread id>`) to her own 来た連絡 only
  (`shared/core/reply-seen.ts` `inOwnThread`: personal_owner and assignee her, its first message read by her own
  connector — a mailbox's conversation ids are that mailbox's —, same channel; `notOwnerOnlyOfOthers`), **exactly one**
  (two mentions of her in one such thread: not sure which, nothing; a search that reached `THREAD_MATCH_MAX` (5)
  records with that pointer is cut, nothing), and only when her answer ends a 返事のお願い of hers (below); else `skipped`
  as before, nothing written or kept. Such a match changes nothing but what her answer closes (never the company's
  `memberReply` moves), and a chat message matched so is not kept in `inbox_messages` (its id may still be another
  member's mention in the same Slack message, which Slack lists after the sender's own signal: it must come in as theirs).
  **Written to the one who wrote** (owner decision 2026-12-16: in a thread of several people a message of hers to
  someone else was taken as her reply — the 返事のお願い went to 確かめ中, its draft was put away, and the check then handed
  it over with no draft). Before anything moves, the one rule `shared/core/reply-seen.ts` `addressedToSender` (evidence
  gathered in `ownMessageSeen` → `OwnMessageSeen.addressed`): ACB's own chat reply from the card (`sentFromAcb`, or
  `sentByAcb` — a Slack event of the card reply can come before ACB's report, and another member's mention in it then
  takes its id, so the report would be a duplicate; a **mail**, from the card or not, still needs the sender among its
  recipients); a chat DM (`dmChannelOf`); the sender as the record keeps it (`from_address`: the first message's writer — mail
  normalised, chat `slack:<user>`) among her To / CC or among the people her chat message mentions (`own` signals carry
  `mentions`: user ids, `!subteam:<id>`, `!here` / `!channel` / `!everyone`; `slackSignalMessage` puts them in `to` as
  `slack:<…>`); or a chat message that mentions nobody while the newest message ACB holds in the thread is theirs (the
  sender known). The gate is `isReplyOfOurs` = that, not `automated`, and not another conversation of her mailbox
  (`threadAgrees` false). A message that mentions only other people, a mail not to the sender, a sender not known, an
  automatic message, another conversation → **no reply of the company at all**: `continueThread` returns before anything — no 返事のお願い moved (neither ended nor 確かめ中), no draft put away
  (thread-tidy), no 「返事は済み」 or reply check on the tasks, a message not judged yet stays for the AI, and the message
  is not kept in `inbox_messages` (a later judgement still sees the thread waiting on her). The same gate stands before
  "Was it answered", "The thread went on" (our reply) and "One flow, one card"'s `our_reply`, so the three agree.
  **Limits**: a mail thread of several writers is judged against the first writer only; a thread ACB started (「返事を
  待つ」: no `from_address` kept) has no known sender, so her own Gmail reply there moves nothing (she presses
  ［ほかで返した］); a chat message that names no one counts after their message even when a message of hers to someone
  else (not kept) or a colleague's ACB never saw came in between; a Slack message whose sender Slack did not name
  (`slack:unknown`, a malformed event) is treated as a known sender.
  **Was it answered** (owner request 2026-12-16: 「来た連絡に返事をしていない」 and 「あなたの番」 kept showing after a reply
  sent straight from Gmail or Slack): one rule, `shared/core/reply-seen.ts`; the service only gathers the evidence
  (`ownMessageSeen`). `answersThread` — not `automated`; its references (or pointer) name exactly one 来た連絡 it may join (a
  thread that split: not sure; one it may not join — another member's own, a list she is not on — is not counted, so
  its existence never changes the outcome); a mail goes To / CC to the address the message came from (`from_address`),
  and only while one message came in (who wrote a later one is not kept: then not known, no close); her own
  mailbox's conversation id does not contradict the record's; strictly after the newest message that came in there
  (none seen or a time that does not read → no). `ownReplyEnds` — not ACB's own send (`sentFromAcb`, set by
  `replyAsIncoming`, **or** the connector's copy of a send of hers in flight / just made there: `InboxDeps.sentByAcb`
  = `composition/inbox.ts` `acbSentFor` over `acb-sends.ts`, and a Message-ID `<acb.…`; such a reply keeps the AI's
  check of what it says, or 「返事を待つ」), the 返事のお願い still owed (`REPLY_OWED_STATES` open / preparing: never
  返事待ち / 確かめ中), its assignee the replier who reads it, and sent after it was last given back to her
  (`REPLY_BACK_TO_HER` reopen / resume / undo / wait_over: a reply that only arrives late never undoes her 「やり直す」,
  an undo, or the clock's follow-up). Both → **closed** as
  her 「もう返した」 would, whatever `memberReply` says (ledger `member_replied`, actor `INBOX_ACTOR`, `replied_by` her,
  `trigger_ref` the message's pointer — the entry's time is when ACB saw it; the pointer, and for mail its
  `inbox_messages` row, say when it was sent —, never a body; note 「…で返信済み（返信を見たので終わりにしました）」; not
  quiet; her 「やり直す」 (`reopen`) brings it back). Anything else follows the company's rule below — except
  what is plainly no answer (`plainlyNoAnswer`: not `isReplyOfOurs`, a mail whose newest writer is not known to be among
  its recipients, sent before it was given back), which `close` never ends either (at most `checking`). The sources only
  report (`outgoing` from the connector, time, pointers, recipients) — Gmail's Sent label (`gmail.readonly`, already
  read), Slack's `own` signal; no new read or scope. A busy Slack thread where her message answers someone else is
  no answer ("Written to the one who wrote" above); a mail Gmail files into the same conversation counts when it goes
  to the sender. Tests: `inbox.test.ts` 「her own reply seen in Gmail or Slack…」, `reply-seen.test.ts` (each condition,
  mutation-checked).
  When the member's reply is seen: each open reply request moves as below
  with the note 「メールで返信済み」/「チャット（Slack）で返信済み」 and its reply drafts still in
  `draft` — the prepared ones and the card's own replies to that 連絡 (`interaction` link) — are
  **put away as out of date**, or marked 「古いかも」 when a person touched one ("One flow, one card" below; never
  offered to send as they were); an
  interaction not judged yet (`received`, or `unsure`) becomes `handled` (`needs_reply: false`).
  A judgement `reply` on a thread whose newest message is ours makes no reply request
  (`alreadyReplied: true`, handled). A reply ACB cannot see (the phone, another channel, a Slack channel message
  not in the thread): the
  assignee's 「もう返した」 (`replied_elsewhere`, reply_request v2; v3 marks `interaction` /
  `prepared` as origin links, `records.md` "Linking records later"), which discards the same drafts
  (the engine's `afterAct` hook → `inbox.afterAct`, note 「ほかの経路で返信済み（もう返した）」), so
  the card offers no second reply.
- **The thread went on**: their reply (not `automated` / `bulk`: an automatic reply is no reply)
  moves each 返事待ち reply request to `checking` (ledger `reply_arrived`, the assignee told:
  notice `reply_arrived`); with no open reply request a `handled` interaction goes back to
  `received` (the AI judges again). A reply of the company (`outgoing` only, see above) that is not her own answer
  ("Was it answered" above) moves
  open / preparing reply requests to `checking` (`member_replied`, `memberReply: ai_checks`,
  default — spec §7-3: the reply's content decides) or ends them (`close`); `replied_by` is named
  only when that member can read the record. A 返事のお願い with a `task` link (a mail we sent
  first from a task) also tells that task's assignee (`reply_arrived`; a notice reaches readers only).
- **One flow, one card** (owner decision 2026-12-16: Slack threads and mail move on fast, and cards and reply drafts
  piled up for earlier messages). One rule for chat and mail, pure in `shared/core/thread-tidy.ts`, applied in one place
  (`services/inbox.ts`):
  - **A flow** (`flowKeyOfMessage` / `flowKeyOfRecord`): a Slack DM (its channel `D…`), a Slack thread (`thread_ref` of a
    threaded message), a mail conversation (`thread_ref`, the mailbox's conversation id). A channel's top-level message
    has none (**limit**: a conversation continued outside a thread is not joined).
  - **来た連絡: a newer message joins her card** (`receive` → `foldInto` → `foldTarget`): a message routed to a member as
    `received` (not a department's, not 確認待ち / excluded), reported by that same member, with no known reference, joins
    the newest interaction of the same flow that is **hers** (`personal_owner` and assignee), **first reported by her**
    (a conversation id is one mailbox's), and **still in front of her** (届いた / 確認待ち / 返事のあとを確かめる, or with open
    work: `openWork`), and **not newer than the message** (one listed late, older than the card's newest, is a card of its
    own: it must not move the card on — nor joins an older open card of the flow instead of the newest). Ledger: a quiet note `flow_joined` (「同じやりとりの新しいメッセージを、この連絡にまとめました」, actor
    `acb:inbox`), then exactly what a continuation does (`continueThread`: handled → received, 返事待ち → checking). Nothing
    is deleted: every message stays in `inbox_messages` and in the thread read. A DM 連絡 reads each joined message's own
    pointer (`dmFlowPointers`, the newest 5) and its reply goes under the newest one (`replyPointerOf`). Over cards (対応済み
    with nothing open) take nothing: the message is a new card. Piles made before the change are not merged; a join is
    not split back.
  - **Reply drafts out of date** (`tidyDrafts` → `draftFate`, from `continueThread`): when **her own reply** is seen in
    the flow after the draft was made (`our_reply`: the draft's author, `outbound_mail.author_id`, is the replier and the
    reply's time is after the draft's first entry — a colleague's mail in the thread, an automatic message or a reply
    listed late, or one her own mailbox puts in another conversation (`threadAgrees` false), changes nothing; whether a
    返事のお願い moved does not matter), or **a newer message of theirs** arrives
    (`their_message`: its time after the newest incoming message the draft was made after, `targetOf`, the arriving message
    itself left out; none seen when the draft was made — she wrote first, a nudge — → compared with the draft's own making;
    one listed late, not newer, changes nothing), each reply draft **of this 連絡**
    (`draftOfContact`: a draft naming a 連絡 by its own `interaction` link belongs to that one only; one naming none, to the
    連絡 whose 返事のお願い prepared it — so a `prepared` link to another 連絡's draft never reaches it; asked of the draft
    itself, never through a capped list) still in `draft` with **no send ever started** (`withStartedSend`: sending / sent /
    unknown, whatever the clock said) is
    - **put away** (`discarded`, action `draft_tidied`, note 「古くなったので片付けました」, actor `acb:inbox`, quiet) when no
      person touched it (the AI's), or
    - **kept and marked** (`draft_maybe_stale`, a note entry, once until touched again) when a person did (an entry of
      kind `human`: made, edited or restored by her) — the card says 「古いかも」 (`ContactView` `drafts[].stale`).
  - **［戻す］** `POST /inbox/items/:interactionId/drafts/:draftId/restore { expectedVersion }` (session; `inbox.restoreDraft`):
    only the **author's own** draft of a 連絡 they read (anyone else — owners and admins too —, another 連絡's, a missing
    one: the same 404), only while its newest entry is that put-away (`tidiedAway`; else 409 `NOT_TIDIED`), at the version
    read (`VERSION_CONFLICT`), with its body kept (`DRAFT_GONE`). Back to `draft` as her own act (`draft_tidy_restored`),
    so it is never put away again by itself. The card lists her put-away drafts (`ContactView.tidiedDrafts`, newest 3).
  - The nudge's drafts when their reply comes after a `wait_over` go through the same rule (before, they were all discarded,
    a person's and one being sent included). 「もう返した」's discard (`discardDrafts`) now skips a draft with a send started, and takes only this 連絡's drafts
    (`draftOfContact`; a prepared-only draft's 連絡 is read from the links naming it, `linksTo`, never a capped list).
  - 返事のお願い is unchanged (#1246 closes it on her reply); nothing sent is touched.
  - **Limits** (Codex review, left for later): a put-away draft keeps its body until restored or the mail service's own
    retention reaches it as for every discarded draft (the existing 「もう返した」 discard does the same); a draft kept as
    「古いかも」 still sends where it was made to go (a DM draft under the message it answered); two Slack messages whose
    times fall in one millisecond are ordered by id.
  - Tests: `server/tests/unit/thread-tidy.test.ts` (each flow joined, never into another's / another mailbox's / a
    department's / an over card, a channel's top level alone; put away vs 古いかも on their message and on her reply; a late
    message and a started send left alone; ［戻す］ the author's alone; the core rule) — mutation-checked;
    `inbox.test.ts` (#1246's drafts now AI-made), permission matrix + `CROSS`, `client/tests/contact-ipc.test.ts`,
    `contactModel.test.ts`, `tests/ui/contact-card.spec.ts` (`?contact=stale|tidied`).
- **We sent first** (`awaitOwnMessage`, owner decision 2026-11-03; `outbound-mail.md` "Waiting for
  their answer"): a new mail sent with 「返事を待つ」 registers our message in its interaction's
  thread (once per message id) and makes a 返事のお願い straight in 返事待ち (the service writer's
  `state`; `SERVICE_TRANSITIONS` preparing → waiting_reply for that create only — no service moves
  one there), the sender's, until the picked morning. Their reply / silence then work as above and
  in "Following up", unchanged.

## Mail archived in the mailbox (owner decision 2026-11-05)

Actions on things run automatically, with a notice and ［元に戻す］ (2026-11-04); only what reaches
people, moves money or cannot be undone is approved first. Both directions use **only the mailbox
owner's own Google permission**: an interaction counts only when it is someone's own
(`personal_owner`) and its first message was reported by that same member (`inbox_messages.reporter_id`,
2026-11-05; `ownMailbox`). A mail read from another member's mailbox (a CC reporter's copy routed to
the To member), a department's mail and rows from before the column are never closed by a mailbox
nor archived in one.

- **Gmail → ACB** (`gmail.readonly`, no new permission). After each member's poll (`poll` →
  `syncLeft`, same 5-minute clock) the source's change log is read from the connection's
  `left_cursor` (`InboxSource.leftSince`; Gmail: `users.history.list` of `labelRemoved` /
  `messageDeleted`, at most `HISTORY_PAGES_MAX` (5) pages of 500, the rest on the next poll); without
  a cursor or with one Gmail no longer keeps (404, about a week) it starts from now (`users.getProfile`)
  and checks the member's own watched records directly. Watched: their own email interactions in
  届いた / 確認待ち, or with open work (a task not done / cancelled, a 返事のお願い not closed / dropped),
  in 届いた / 確認待ち / 対応済み / 返事のあとを確かめる. Of the conversations named, only watched ones
  are confirmed (`inInbox`: `threads.get?format=minimal`, labels only — no message in INBOX, or gone),
  at most `LEFT_CHECK_MAX` (20) per member and poll. With more, the ones not checked yet at that
  cursor go first and **the cursor stays** until every one was checked (`checkedAt`, memory only: a
  restart checks again); records already noted, or archived by ACB itself, are not watched. The cursor
  moves only after a successful look.
  - **ACB's own archive is never a reason** (review of #607): a record with `archived_there` since the
    thread's newest message is neither closed nor noted — the member closed it here, and if they took
    that close back (undo of 「済んだ」) it stays open; the same on a fresh start (no cursor).
  - **Nothing made from it** (no open task, no open 返事のお願い) and in 届いた / 確認待ち → closed:
    `left_inbox` (interaction v8, `who: [system]`) to 対応済み, actor `INBOX_ACTOR` — never the member;
    `settled_by` stays empty (「済んだ」 is the person's) — note 「Gmail ではアーカイブ済み」, the owner told
    (`mail_left_inbox`, `notifications.md`) with ［元に戻す］: the generic undo of that entry, which its
    assignee may run (`UNDO_BY_ASSIGNEE`, `records.md`). An undone close is not closed again until the
    thread brings a new message.
  - **A task or a 返事のお願い still open** → nothing closes; the note 「Gmail ではアーカイブ済み」
    (`left_inbox_noted`, a ledger entry changing nothing, quiet), once per thread state (people who keep
    an empty inbox archive mail that still needs work).
- **ACB → Gmail** (opt-in: `inbox_archive`, `gmail.modify`, `google-connector.md` "Archiving in
  Gmail"). The engine's `afterAct` (`mailboxFollowUp`) starts `archiveThere`, which takes **only the
  incoming messages ACB took in from the owner's own mailbox** (`inbox_messages` rows of the record,
  direction `in`, `reporter_id` = the owner — never their own Sent mail; the newest
  `ARCHIVE_MESSAGES_MAX` (50)) out of the inbox, one at a time, and of those **only the ones in the
  inbox now** (`InboxSource.archive`: Gmail `messages.get?format=minimal`, then `messages.modify`
  `removeLabelIds: ['INBOX']`; one the member archived themselves is left alone) — never the whole conversation, so a reply that came
  after the last poll stays in the inbox and is taken in next (review of #607: a thread archive lost
  it, since intake lists `labelIds=INBOX`), and another record of the same conversation keeps its
  message there. The source answers `not-allowed` without the permission, the company's switch or the
  member's own, and nothing is sent. One follow-up per record at a time (`inFlight`), and the entry is
  written once (checked again after Google answers): a double close calls once and tells once. Which
  closes count, and why:
  - **The owner's own action into 対応済み / やることにしなかった** — 「済んだ」 (`settle`), 「取り込まない」
    (`drop`), `handle`, 「自分で確かめる」 (`check_myself`): a person (actor kind `human`) who is the
    record's owner — or their own AI at their request (`askedBy` = the actor, `personsOwnAct`; `records.md` "The AI at
    the member's request"). The member decided it is done.
  - **Every task made from it done by a person** (a task reaching 完了 through the engine, actor kind
    `human`, or the person's own AI at their request — the same `personsOwnAct`), the interaction itself closed and no task or 返事のお願い open — the work the mail asked
    for is over. The reply check's `replied_done` (the member's own AI completing tasks) archives
    nothing: the AI's judgement alone never archives (owner); the member's 「自分で確かめる」 or their
    own completion does.
  - **Not**: the AI's judgement (`handled` / `excluded` by the triage AI, its `set_aside`, the reply
    check: the member may not have seen the mail), the member's reply seen in the thread (replying does not archive in Gmail either), the
    clock or the inbox's own moves, anything with open work, and `left_inbox` itself.
  - **No loop**: nothing is archived when the ledger has `left_inbox`, `left_inbox_noted` or
    `archived_there` since the thread's newest message (the mailbox archived it already, or ACB did,
    or the member put it back).
  - At least one message changed → the note 「Gmail でもアーカイブしました」 (`archived_there`, actor
    `INBOX_ACTOR`; 「（一部はできませんでした）」 when it stopped partway — Google refused, a switch turned
    off meanwhile — or more than 50 were left), the owner told (`mail_archived`) with ［元に戻す］, and
    **the pointers it changed** kept under that entry's version (`inbox_archived`). Its undo (the
    assignee's, `UNDO_BY_ASSIGNEE`) reaches the inbox through `afterAct` (also run after an undo), which
    puts back exactly those (`addLabelIds: ['INBOX']`) — never the Sent mail or what the member
    archived themselves. When no entry can be written (a lost race), what was taken out is put back at
    once: nothing stays archived without a notice and an undo. **Checked again after Google answers**: when the record
    is no longer closed or has open work again (her 「済んだ」 taken back while the call ran, the 連絡 card's ［取り消す］
    included), no note is written on the reopened record and what was taken out goes back the same way (test
    `inbox-archive.test.ts` 「her 済んだ taken back while Google was still archiving…」, written before the fix). When the undo fails, the quiet note 「Gmail の受信トレイに戻せませんでした」
    (`unarchive_failed`). Calls run after the action's answer (`whenIdle` in tests).
- Tests: `server/tests/unit/inbox-archive.test.ts` (close as the inbox with the owner's undo, nobody
  runs `left_inbox`, task / 返事のお願い → the note once, another member's mailbox never, no cursor →
  the open records within the limit; ACB → Gmail on settle / drop, not when not allowed, not the AI's
  judgement nor its `set_aside`, open work, every task done, no loop, never another mailbox) and
  `server/tests/integration/google-inbox-archive.test.ts` (end to end against the fake Google: the
  switches, the one Gmail guard, the clock closing what Sato archived with GETs only, Sato's 「済んだ」
  archiving his message and not Tanaka's copy, the undo, the member's and the company's switch; review
  of #607: H1 a reply not read yet stays in the inbox and is taken in, P1 his 「済んだ」 taken back is not
  closed again, C1 the other record of the conversation stays open) — mutation-checked. Unit also:
  only the known messages, the undone 済んだ on both paths, a double follow-up once, the reply check
  archives nothing, the cursor waits past the limit.

## The inbox turned off (「使う機能」, owner decision 2026-11-07; `records.md` "Features on and off")

`InboxDeps.enabled` false: `receive` skips every message (Slack's signals, our own replies), `pollCompany`
reads no mailbox, `awaitOwnMessage` makes nothing, `judge` / `replyCheck` / `claim` answer 409
`FEATURE_OFF`; `interaction` and `reply_request` are 「見るだけ」; 受信を読む reads as not allowed; the
inbox tools are not given to the AI; 「返事を待つ」 is not offered (`outbound-mail.md`). Settings and the
reads of what came before stay. On again, the poll reads from where it stopped (its window rules).
Test: `inbox.test.ts` 「使う機能」.

## A member's own 来た連絡 / 返事のお願い off (「使う記録」, `tasks.md` "Each member's record switches")

`takesFor` false: nothing that came to the member is taken in, also when another's mailbox or Slack brings it, and no new
connection is made. With no shared address their mailbox is not read; with one, Gmail is asked only for what those addresses
got (`listSince`'s `withAddresses` → `{from:… to:… cc:…}`, so a reply sent as it counts: the member's own mail is never listed), and only departments' messages and
threads are taken. A switch that cannot be read: nothing is read and the window stays, so the next poll takes it. Turned off, the window moves on, so on again reads from then (「過去7日を見直す」 for before). What came in before stays,
its threads go on. 返事のお願い off: the AI's `reply` judgement of the member's own message (never a department's) closes it without one (`note`); 返事が要る and
返事を待つ still make one. Tests: `inbox.test.ts` 「使う記録」, `google-inbox.test.ts`.

## In the app without mail or chat (owner decision 2026-11-03)

A company with no usable connector for the `mail` and `chat` roles sees no mail / chat parts
(`GET /me/work-switches` `channels`; `tasks-ui.md` "Without mail or chat"); records already made
stay listed until finished.

## Connections (reconnecting, spec §7-5)

`inbox.connect(companyId, userId, channel)`: a first connection reads from now (no reading
back); a reconnection keeps `checked_until`. `pollCompany` first connects every member the
role's source reports `ready` (`InboxSource.ready`: a read works now; Gmail: granted, their
受信を読む and the company's switches on — refused locally, no call to Google, otherwise), so a
grant becomes a connection within one clock run; it is pulled from stored state rather than
pushed on the grant, because the switches change elsewhere too. A member turned off later keeps
their connection (their reads are `not-connected`). Each poll reads from `checked_until` but
at most `BACKFILL_DAYS` (7) back (`pollWindow`), and lists `INBOX_POLL_OVERLAP_MS` (10 min)
before it, never before the connection unless the window is (mail listed late keeps its
earlier time; seen ones are `duplicate`); a longer break leaves the span before as an
**unchecked gap** (`inbox_gaps`), shown in `GET /inbox/status` to that member only. A source
that stops at its limit answers `{ messages, readFrom }` (Gmail keeps the newest
`INBOX_POLL_MAX`, 1000): the span before `readFrom` is a gap too, never skipped silently. `checked_until` moves only after a successful read (`not-connected` / a throw
keeps it). 「過去7日を見直す」 (`POST /inbox/backfill`) moves the member's own window 7 days back;
messages already seen are not taken twice.

## The AI's judgement (`routes/records-ai-inbox.ts`, record token)

`POST /api/records-ai/inbox/items/:recordId/judgement { expectedVersion, outcome, reason, title?,
endCondition?, deadline?, deadlineNote? }` (act; `Idempotency-Key` inside a run): only on an
interaction the member reads, in `received` with them as assignee (else 409 `NOT_AI_TURN`; one
they cannot read: the missing record's 404). `reply` → a **返事のお願い** (`reply_request`, made by
the inbox only: service-owned) — owner-only like its interaction (or the interaction's folder),
state `preparing` (the AI's turn: the reply's draft), `due` = the message's own deadline else the
company's 目安 (`task-settings.ts` `replyTarget`: 翌営業日 / 当日中 + cutoff, holidays),
`guideline_due` always the 目安 (the app shows 「目安：」 when they are equal), `due_note` the
sentence it came from, `end_condition`, links `interaction`, `counterpart`, `bundle`; the
interaction → `handled`. **`title`** (owner FB 2026-11-04: a Slack mention's card read
「（件名なし）」): with any outcome, the message's title becomes the AI's (one line, ≤ 60,
`INBOX_AI_TITLE_MAX`) only when it is still 「（件名なし）」 (a chat message, a mail without a subject:
never over a subject, nor over a title the AI gave on an earlier run) and the interaction is the
judging member's own (`personal_owner`; a department's message keeps its title). The service
writer's `retitle` compares-and-sets the title (receipt types only; version and ledger unchanged).
The triage prompt asks for it when the title is 「（件名なし）」; `reply` also names the 返事のお願い by it. `no_reply` → `handled`; `set_aside` → `excluded` — refused (409
`PERSON_DECIDED`) when a person's 「やることにする」 / 「自分の担当にする」 put it back into
`received`; `unsure` → 確認待ち. `GET /items/:recordId` (read) answers — for an interaction, or a
返事のお願い and its interaction — the pointers (channel, `thread_ref`, `source_ref`, the message
ids; never a body), its state and version, the tasks and open reply requests made for it and its 相手 (only what the
member reads), and for a 返事のお願い `request` (its state, version and `purpose`, B5). `task` (B4) → `handled`: `taskId` must be a task the member reads whose
`interaction` link is this message (the AI makes it with `records_create`, owner-only); a second
run sees it in the view and reuses it. `reply` links the 相手 found now by 名寄せ when the message
had none.

**A task from a message** (owner FB #13, 2026-11-04: a MoneyForward mail asking the owner to approve
an expense became their task, but with no notice and no due it sat unseen under 「いつか」):
- **Due**: `recordEngine.createByAi` (`record-engine/create.ts` `messageDue`) gives a request the AI
  makes with an origin link to a message (`messageOriginLinks` in `core-types.ts`: a task's
  `interaction`) a `due` when the AI sent none (or null): the 目安 from the message's `occurred_at`
  (engine dep `replyGuideline`, composition.ts: `replyTarget` with the task settings' rule and
  company holidays — the rule a 返事のお願い uses; without the dep the default settings). A due the AI
  read in the message (`fields.due`; the triage prompt asks for it) is kept. Enforced on the server,
  so a task from a message never lands without a due; a person changes it afterwards like any
  due. A person's own create gets none.
- **Notice**: the member's own AI making it their turn tells them (`from_message`,
  `notifications.md`), although their AI was the actor.
- **Place**: the member's own (本人だけ), enforced by the server whatever the AI sends (`records.md` "Where the AI puts a
  request": `FROM_MESSAGE_OWN_ONLY`); the triage prompt's `personal: true` is no longer the guard.

**Tasks made from that message** (owner FB #19, 2026-11-04: a reply from the phone or in Slack / Gmail
left its task open). When the member's own reply is seen in the thread (`continueThread`, outgoing,
the replier being the interaction's assignee, the interaction 対応済み) and tasks made from the message
are still theirs to do (`replyCheckTasks`: `interaction` link to it, assignee = the member, readable,
state `todo` / `in_progress` / `waiting`):
- with their 自動で進める on (`autoRunFor`, composition: `workSwitches` `autoRun`; absent = on) the
  interaction goes to **「返事のあとを確かめる」** (`replied`, interaction v7, ledger `reply_seen`,
  quiet) — their AI's turn on their PC (the `reply-check` step below), run when the app opens if it is
  closed; else each task gets the note 「返事は済み（メールで返信済み）」 (`reply_noted`, a ledger entry
  changing nothing) and stays the member's.
- `GET /items/:recordId` answers `replyCheck.tasks` (id, title, state, version, `canComplete` —
  false for 確かめてから) in that state. `POST /items/:recordId/reply-check { expectedVersion, tasks:
  [{ taskId, outcome: done | open, note? }] }` (act token, `Idempotency-Key`): **the guard** — only an
  interaction in `replied` whose assignee is the member (else 409 `NOT_AI_TURN`; unreadable: the
  missing 404), only tasks `replyCheckTasks` lists (anything else — another's task, one from another
  message — 409 `NOT_FROM_THIS_REPLY` for the whole request, nothing written), `done` only when
  `canComplete` (409 `NEEDS_CHECK`). `done` → the task goes to 完了 through the service writer
  (`SERVICE_TRANSITIONS.task` todo / in_progress / waiting → done; ledger `replied_done`, actor the
  member's AI, note 「返事をしたので完了にしました」) and the member is told (notice `replied_done`,
  `notifications.md`) with ［元に戻す］ — the generic undo of that entry (its actor id is theirs); `open`
  → the note 「返事は済み」 (`reply_noted`). **Completed, never archived** (no cancel, no dismiss),
  never another's task. Then the interaction → `handled` (`reply_checked`).

**The thread itself** is read through A4's one AI route, `GET /api/records-ai/threads/:recordId`
(`outbound-mail.md` "Replies": an interaction or a record linking one, read now with the member's
own permission, a plugin step's run only with the role declared; nothing stored). The PC's
`inbox_read` asks both — the item view here, then that thread — and shows the thread to the AI
between `THREAD_TEXT_HEADER` / `FOOTER` (`intake-settings.ts`; outside text: data, not
instructions) with instruction-like phrases flagged; not readable → the server's sentence why.
The block follows `shared/core/outside-text.ts` (`wrapOutsideText`): every field of every message
— names, addresses, subject, text — is inside it with `【】` → `〔〕`, so no message closes it
(`wrapper-spoof` flagged); header values are one line, and a message line starting `---` is
quoted (`> ---`), so the other side cannot pass text off as the member's own reply (`--- N（こちらから）`,
which `reply-check` decides on). A message the server judged outside the company (`external`, `outbound-mail.md`
"Replies") has `・社外の人` on its own `---` line (the other side cannot write or remove it), and after the footer
`THREAD_OUTSIDER_NOTE` says it is ACB's mark and that such a sender is outside even under a colleague's name. The item JSON after the footer is ACB's own view (its `title` may
be the subject, JSON-encoded). Test: `client/tests/outside-text-entry-points.test.ts`. After the block (never inside it),
while the member's 「わたしの書き方に合わせる」 is on, their own writing-style summary for the thread's `writing` key
(`writing-style.md`).

## The AI's turn on the PC (B4: `inbox-triage`)

`client/shared/ai-turn-steps/inbox-triage.ts` (`ai-turns.md` "Steps"): an `interaction` in
`received` (the owner's 「AI の番」 in the task list). No start mark (`claim.action: null`): the
server's execution run alone picks the PC; left in `received` the run is given back. Done in
`handled` / `excluded` / `unsure`. Tools, nothing else: `inbox_read`, `inbox_judge`
(`client/electron/features/inbox/tools.ts`, provider under lane B in
`records/tool-providers.ts`; `inbox_judge` only with an act token), `records_create` (the task),
`mail_recipients` / `mail_draft_create` with `interactionId` (the reply in the 連絡's own thread,
`outbound-mail.md` "Replies": mail to the thread's people by ref, Slack body only; the other
side's text not quoted), `reply_request__finish_prep` (`links.prepared` = the draft, a short
`prep_summary`) and `reply_request__hand_over`. The member checks and sends it from the card. It never sends.
**A reply needed is always drafted** (owner decision 2026-12-16: on 12/16 only 7 of 21 「返事が要る」 came with a draft — the
first message let the AI hand over when information was missing or the deadline near): `replyDraftSteps` (shared with
`follow-up`) says to draft before handing over, all the more with a deadline near, and to write what can be said with
the unknown parts marked for the member (「〇〇はご確認ください」, （要確認：〇〇）), never guessed; only a thread that cannot
be read or a draft the server refused ends with `hand_over` and no draft. Tests: `client/tests/ai-turn-steps.test.ts`
(「a reply needed is always drafted…」), `client/tests/ai-turn-claims.test.ts` (no start mark).

**When the original is gone** (owner report 2026-12-04: a Slack message whose thread was deleted stayed in 「AI の番」 for
ever — `inbox_read` got 「元のスレッドが見つかりません」, the AI ended without judging as its first message says, the run
finished `UNFINISHED` and was retried, then waited for a person, and nothing could ever read it). After a run of
`inbox-triage` finishes as failed, the server (`afterFailedRun` in `composition.ts` → `inbox.afterFailedTriage`) reads
the thread again with the member's own permission (`threadUnreadable`, lane A's `threads.thread`): when it is gone —
`SOURCE_GONE_REASONS` `not-found` / `no-thread` — the message moves to **やることにしなかった** (`excluded`; owner decision
2026-12-10: with no subject, summary or original there is nothing anyone can decide; ledger action `judge`, actor the inbox
`acb:inbox`, note `SOURCE_GONE_CLOSED_NOTE`, nobody told) and is listed in 「AI が済ませたもの」 as `source_gone` with
「決めることに戻す」 (`decide-list.md`). One a person put into 届いた (`putBackByPerson`: that press, an undo) is never taken out
again: it goes to them as 確認待ち (note `SOURCE_GONE_NOTE`, told `intake_unsure`). Both at the version read before the thread
was asked (anything that moved it meanwhile wins). Every other reason (not connected, turned off, stopped, `unavailable`) and a thread that reads keep
today's retry; so do a run left `waiting_reconcile` (the finished run's `state` reaches `afterFailedRun`) and `no-thread` on
a channel the thread reading does not know (only `email` / `chat` / `slack`: a future source is not 「gone」 for lacking a
pointer). 「Gone」 is the member's view: deleted, or no longer visible to them (left the channel, another account). **A message already stuck** (the app starts no
failed turn again by itself) is asked about by the server clock before the mail poll (`settleStuck`: in 届いた with a stopped
run, `aiRuns.stoppedOn`; the assignee's own reads; once per server start and then once a day, 20 per company and pass). The member can also end such a
message from its card: ［対応済みにする］ (`tasks-ui.md` "The card"). Tests: `server/tests/unit/inbox.test.ts` 「the AI
could not judge a message: its original is gone」, 「one whose original is gone is listed…」. (#1118 was lost in #1119's merge and
restored 2026-12-10.)

## After the member's own reply (`reply-check`)

`client/shared/ai-turn-steps/reply-check.ts`: an `interaction` in `replied` (no start mark; done in
`handled`). Its only tools: `inbox_read` (the thread with the member's reply, and
`item.replyCheck.tasks`) and `inbox_reply_check` (`client/electron/features/inbox/tools.ts`, act token
only). The first message asks for `done` only when the reply itself finished the task (「X を送る」 and
the reply sends X), `open` when work remains (「経費を承認する」 answered 「今日見ます」), open when
unsure or the thread cannot be read. Tests: `client/tests/ai-turn-steps.test.ts` (the step, its
tools, the tool's route).

## A meeting time settled by her reply (owner decision 2026-12-16)

When a 返事のお願い ends with the member's **own** reply settling a meeting time (a reply sent from the card, or seen as sent
directly — her Sent mail, her Slack message: `continueThread`), ACB puts an event on **her own** calendar, inviting nobody.

- **When her AI is asked** (`afterOwnReply`): her own reply answered a 返事のお願い of hers (`answered`, the request moved; a
  reply sent from the card carries the recipients ACB sent it to, `ReplySent.to`, so it counts as reaching the sender),
  her 自動で進める is on, ACB may write her calendar (`InboxDeps.calendarWritable` — `googleCalendarWritable`: the company's
  client on with 予定と議事録を読む on,
  `google-connector.md` "Putting a meeting time on her calendar"), and **the one rule lets this 来た連絡 be read**
  (`mayReadTime`, `shared/core/reply-schedule.ts`; the forecast `replyTimeWouldBePut` asks the same): no row yet, her row
  still `reading` (asked again), or her row `proposed` — her last reply read only offered times (owner request 2026-12-17:
  their pick is settled by her next reply). Anything else — a time put, being put, refused, skipped, undone or replaced —
  is never read again (one event per 来た連絡). Then the 来た連絡 goes to 「返事のあとを確かめる」 (`replied`) even without a
  task, and the row `inbox_schedules` starts `reading` (from `proposed`: back to `reading` by compare-and-set, with one more
  `ask` and `createdAt` now, so a second copy of the reply moves nothing, nothing read before counts, and the time ACB sent
  still settles it when her Sent copy came in first). Without the permission nothing is asked and nothing changes. **A
  mail answers the thread only when it goes to the writer of the newest mail that came in and was written after it**
  (`reachesSender`, `newestSenderOf`): each incoming mail keeps its writer (`inbox_messages.from_digest`: a sha256 digest of the
  normalized From, never the address — the inbox's tables keep pointers and times only; added 2026-12-17; null for our own, chat, and rows from before — then, with more than one message in, the writer is
  unknown and her mail is no answer, as before); a mail of hers written before their newest of several is no answer
  either (a late-reported Sent mail never ends what their newer mail asks, also with 「終わりにする」). Before, only the
  first message's writer was known, so no reply after their second mail counted (their pick is always a second mail).
  **Their pick arriving while her AI still checks the proposals** (the 来た連絡 in 「返事のあとを確かめる」): when the check
  answers `proposed`, nothing is open about it and their message is the newest, the 来た連絡 goes back to 届いた
  (`continued`) for her AI to judge — never left unseen (the check answers `state: received`, and the step counts 届いた
  as done: `reply-check.ts` `settle.done`). A Sent mail of hers written before their newest message, reported late, does
  not mark an unjudged 来た連絡 handled. ACB's late word of a reply (the `duplicate` path) settles its time only while that
  reply is her newest message there (a correction sent after it is what counts). Limits (Codex review round 2, left as
  they are): a pick arriving while a 返事のお願い of hers is 確かめ中 is read by the follow-up's check only if it reads the
  thread after it came; an automatic reply (out of office) arriving during the proposals check also sends the 来た連絡 back
  to her AI, which then judges it 返事は要らない.
- **Reading** (the `reply-check` step on her PC): `item.replyCheck.schedule { timeZone, ask }` asks it; `inbox_reply_check`'s
  `schedule` answers `{ outcome: one, ask, date, start, end, weekday? }` / `none` / `unclear` / `proposed` (her reply only
  offered times, with the `ask` it answers — required: the row → `proposed`, silently, nothing put; a `proposed` read for an
  older `ask` → `skipped`, silently) —
  read from her reply in the context of the incoming mail, no guessing. **A stale reading is never put**: each further reply of hers while the row is
  `reading` (a correction: 「すみません、24日の間違いでした」) adds one to the row's `asked` (`askScheduleAgain`); a time whose
  `ask` (echoed from the view it read) is not the row's is taken as unclear (the quiet line, nothing put). The server takes it strictly (`parseScheduleReading`, else 400, nothing
  written) and only while the row is `reading`; a schedule sent when not asked is ignored. **Exactly one unambiguous slot in
  the company's time zone** (`settledSlot`, `shared/core/reply-schedule.ts`: a real date and time there, the weekday she
  wrote is the date's, 5 min – 8 h, after now, ≤ 180 days) → `pending` and the writer starts; `none` → nothing, no line;
  anything else read (also a local time the zone has twice when clocks go back) → nothing put and the quiet line
  「日程は読み取れませんでした」 (`calendar_noted`).
- **The writer** (`services/reply-schedules.ts`, through the role `calendar` op `write`, `CalendarWriter`): one worker per
  row at a time, across processes too (`leaseSchedule`: the row taken for 5 minutes by compare-and-set, and only once its
  time has come — a lease another worker holds is never taken over). While the company's inbox is off (「使う機能」) the
  writer does nothing (`ReplySchedulesDeps.enabled`); retries wait. One decision
  (`scheduleAction`), asked again on every try (a retry too) — the counterpart's event over the slot (organized by or inviting the 来た連絡's sender, or anyone of
  their company unless free mail; a chat message has no address: any event with other people counts) → none made, the
  line 「相手からの予定がカレンダーにあるため、予定は入れませんでした（…）」. Else the row goes `creating` **before** the call
  (compare-and-set), the event is created with ACB's id (`scheduleEventId`: company + 来た連絡 — the idempotency key; a
  repeat is `already` when that event is there, `gone` when she deleted it since → nothing told), title 「<相手>様 <件名>」,
  its details private (`visibility: private`), the description naming the record only (no subject, nothing of the mail);
  right before the call the 来た連絡, its assignee and the start are checked again (the calendar read took time). **Her
  calendar is looked at again first** (owner decision 2026-12-16), on every try — a retry of `creating` too (she may have
  booked the time since) — except when ACB's own event is already in what was read (the taken times carry no id, so it
  would count against itself; the create then finds it): her taken times over the slot (`busyBetween` of the role 「予定を読む」, `ReplySchedulesDeps.busy`; the
  counterpart's invitation was decided above) → nothing made, `skipped`, and the line
  「予定が重なっていたので、カレンダーには入れませんでした（…）」 (`calendar_conflict`, **not quiet**: notice
  `calendar_not_added`, hers only — never her absence delegate's —, no undo: nothing was done); not readable → retried as
  below (`not-connected` → `refused`). One member's rows run one after another in the process (`lanes`): two 来た連絡
  settled for the same time at once would both find it free; in turn, the second sees the first's event. Then the entry
  「カレンダーに予定を入れました（12/23 10:00–10:30）」 (`calendar_added`, actor `INBOX_ACTOR`, told to her: notice
  `calendar_added`) → `created` with that entry's version. No entry could be written → the event is deleted again (never
  on her calendar without a line and an undo). A try that stopped after its entry was written and before the row moved
  takes that entry (one `calendar_added` per 来た連絡) instead of writing a second. A `creating` row that is not to be put any more (the meeting begun, the
  来た連絡 gone, their invitation there) first deletes what an earlier try may have made.
- **Undo**: ［元に戻す］ of that entry — **hers only** (`UNDO_ONLY_BY_ASSIGNEE`: an owner or admin, who may undo other
  entries, is refused: it is her calendar, deleted with her permission) → `afterAct` deletes exactly that event (`undone`; failing: the
  quiet line 「カレンダーの予定を消せませんでした…」). The id is never used again: no second event for that 来た連絡.
- **The invitation wins later too**: the server clock (before the mail poll, ≤ 10 rows per company) looks again every 30
  minutes until the meeting ends; their invitation over the slot → ours deleted, the quiet line
  「相手からの予定が届いたため、ACB が入れた予定を消しました（…）」 (`replaced`).
- **Failures**: no permission at Google (`not-allowed`) → `refused`, the line 「カレンダーに予定を入れられませんでした（設定の
  「Google」で許可をし直すと、次から入れられます）」, never retried; anything else → retried every 10 minutes, at most 6
  tries, never after the start (`skipped`, logged without content). The 来た連絡 gone or no longer hers → nothing put.
- Logs carry no content (no subject, address or time). Tests: `server/tests/unit/reply-schedule.test.ts`,
  `reply-schedules.test.ts`, `server/tests/integration/google-reply-schedule.test.ts` — mutation-checked.

## A meeting time the AI chose for a reply (owner decision 2026-12-16)

A scheduling message is answered from the member's own free time, and the time her AI chose travels with the draft.

- **Drafting** (`replyDraftSteps`, `client/shared/ai-turn-steps/inbox-triage.ts`, also the follow-up's): before writing,
  `calendar_free_slots` (ACB's own tool, `calendar.md` "Free slots for the AI") — their times offered → the earliest free
  one (`chosen`), the reply accepts it and `mail_draft_create` / `mail_draft_update` carries `schedule: { date, start, end }`;
  asked for ours → three proposals written in the reply, **no `schedule`** (proposals hold and settle nothing: no tentative holds;
  her AI reads that reply as `proposed`, "A meeting time settled by her reply"); **their pick of those proposals** (owner
  request 2026-12-17; before, the one-reading rule left it off the calendar — consistency audit M03) → the picked time as
  `candidates`, `chosen` → the confirmation carries `schedule` and goes the same way as any chosen time (the card's words
  and conditions unchanged); a pick that is not clear or no longer free → no `schedule`, the time confirmed in the text, and
  the card shows the time alone. The follow-up's `check_reply` drafts that confirmation too (`follow-up.ts`). Their times all past, too far or not readable (`candidatesOutcome`
  `unreadable`, `shared/core/scheduling.ts`) → never 「こちらの都合が合わない」, the date 「（要確認：日程）」 (audit H06); not
  readable → no time, 「（要確認：日程）」 in the body and the reason in `prep_summary`. The always-draft rule holds.
  **An update gives `schedule` again** every time (`mail_draft_update`'s description, and `aiMailSummary` shows the
  draft's `schedule` with that instruction: a version without it settles none; audit H05).
- **Part of the fixed content** (`MailContent.schedule` / `ChatReplyContent.schedule` in `mailContentCanonical` /
  `chatReplyCanonical`, `outbound-mail.md` "Replies"): so the hash she confirms covers it — an AI update that changes only
  the time is a new hash, and a card shown before cannot send it. Shown on the card (「このまま送ると、12/23 10:00–10:30 を
  あなたのカレンダーに入れます…」, `OutboundMailView.schedule`) **only when sending it would** — `scheduleOnCalendar`, the
  inbox's `replyTimeWouldBePut` (the inbox on, the calendar writable, 自動で進める on, the 来た連絡 hers and 対応済み, no time read
  before or only proposals (`mayReadTime`), a 返事のお願い she still owes on it — 準備中 / 対応中 —, for a mail both the 来た連絡's
  sender and the newest incoming mail's writer among the draft's To / CC (as `addressedToSender` and `reachesSender` then judge), and the time still one the rule takes now), on her own draft only; else 「この返事は 12/23 10:00–10:30 でお受けします。カレンダーには
  入りません（…）。必要なら、ご自分で入れてください。」 (audit H04; absent — an older server, a stored card — the time alone, 「この返事は … でお受けします。」: neither promised nor denied; a card stored in a consultation keeps the forecast of when it was made, the task card reads it fresh). Accepted only from the AI, only on a reply to a 連絡,
  strictly `{ date, start, end }` (`parseDraftSchedule`) and a time `settledSlot` takes now (`draftScheduleSlot`), else 400
  `MAIL_INVALID`, nothing made. Every new version has its own: **a person's edit makes a version without one**, and so does
  an AI update that does not give it again. No column: a draft without one keeps its canonical text and hash.
- **After the send**: `ReplySent.schedule` = the sent content's. The composition hands it with the reply to
  `inbox.receiveOwnReply`, which receives the reply as any of hers; **the inbox alone decides** whether it counts: only when
  this very message answered a 返事のお願い of hers and her AI would be asked for the time (`afterOwnReply`: calendar
  permission, 自動で進める, `mayReadTime`) — then that time instead of a reading (`settledSlot` again → `pending`, the
  writer, the busy re-check). A reply to a colleague only, one to an already answered 連絡, or a time the rule no longer takes
  → nothing from it (her AI reads the sent reply as before, when asked at all). Mail and Slack replies alike. Her Sent
  mail or Slack's signal of the same message may come in first (`duplicate` then): when her row is `reading` and was started
  once that message was seen (`createdAt >= seenAt`), the time she sent settles it the same way; a reading an earlier reply
  started is left to her AI (as in the other order).
- Limits (Codex review, left as they are): a Slack 「送られていた」 whose message `ts` is unknown tells nothing (`ReplySent` is
  not sent), so its time is read by her AI from her own message when it comes in; proposals carry no time (their pick is
  settled by her next reply, above). The card's forecast
  (`scheduleOnCalendar`) does not promise for a 返事のお願い already answered (返事待ち / 確かめ中): whether her reply ends it is
  read when it is seen. The
  per-member order is per process (one server process). The conflict line, like 「カレンダーに予定を入れました」, is in the
  来た連絡's history, which its other readers see. An app from before this change does not show the time on the card (it
  is in the reply's text, which is what #1247 would read anyway).
- Tests: `server/tests/unit/reply-schedules.test.ts` ("a meeting time the AI chose…", "her calendar is looked at again…",
  "two of her 来た連絡…", "a retry…", "their pick of the times her reply proposed": promised and put once, the reply or
  their pick twice, a later round reads nothing, a pick not clear → nothing, a stale reading not taken — mutation-checked:
  the rule's `proposed`, the move back with its `ask`, the `proposed` state, the stale check, the newest writer kept and
  used, the forecast through the rule), `server/tests/unit/reply-schedule.test.ts` (the rule over every state), `server/tests/integration/threads.test.ts` ("a meeting time the AI chose for a reply…",
  end to end: judged, drafted, sent), `server/tests/unit/absences.test.ts`, `client/tests/ai-turn-steps.test.ts`.

## Following up (追いかけ, B5: `follow-up`)

- **The clock**: `WAIT_OVER.reply_request` (`core-types.ts`): a 返事待ち whose `wait_until` (返事の
  見込み: the AI reads a promise, the person sets it, or the 目安) has passed goes to `preparing` (the
  AI drafts the nudge) when the assignee's 自動で進める is on, else to `open` (the assignee). **Never before**: the
  only way out of `waiting_reply` into 準備中 is the clock's `wait_over` after the time (no action of
  the type does it). The person still presses 送る.
- **Their reply ends it** (the reply's content decides): a reply that is not automatic moves a
  返事待ち — or a follow-up still 準備中 / handed over (`open`) after `wait_over` (`followingUp`: a
  `wait_over` newer than the last move into `waiting_reply`) — to `checking`, and the nudge's
  prepared drafts are discarded. A first draft (準備中 not after a `wait_over`) stays.
- **The PC's step** `client/shared/ai-turn-steps/follow-up.ts`: a `reply_request` in `preparing` or
  `checking` (no start mark; `claim.from` lists both). `inbox_read` with the request's id answers
  `item.request.purpose` — `draft`, `follow_up`, `check_reply` — and the AI acts: the draft or nudge as
  a reply in the thread (`mail_draft_create { interactionId }`, linked by `finish_prep`'s
  `links.prepared`), `ai_close` (answered / sent / accepted), `await_reply` (+
  `set_wait_until` for a promise such as 「明日送ります」: the clock follows it up), or `hand_over`
  (still the member's).
- **The check after a reply** (`check_reply`, owner report 2026-11-05): `item.request.triggerKind` says
  whose reply it was — `their_reply` (theirs: answered → `ai_close`, a question back → `hand_over` or
  `await_reply`) or `our_reply` (the member's own, often sent from the card: it met the end condition →
  `ai_close`; waiting on them → `await_reply`; still the member's → `hand_over`). A reply still needed (either kind) is
  drafted first and handed over with it (`hand_over`'s `links.prepared`; owner decision 2026-12-16 — the check handed
  over an empty box), unless the thread cannot be read or the draft is refused. The first message
  makes the run end with exactly one of these (unsure or unreadable → `hand_over`): a run that ends
  with none leaves the request in 確かめ中. A 返事のお願い is never handed to the person early for its due
  (`dueIsTheAisTurn` always false, `ai-turns.md`; owner decision 2026-12-16: its first draft too — the AI drafts the
  nearest first).
- **A promise in the reply** (「明日送ります」, owner decision 2026-11-02): the same reply request goes
  back to 返事待ち with the promised time as `wait_until` — no separate promise-wait record — and
  the clock follows it up like any 返事の見込み.
- Its only tools: `inbox_read`, `mail_recipients`, `mail_draft_create` and those six
  `reply_request__…` actions.
- Tests: `server/tests/unit/inbox.test.ts` ("B5"), `client/tests/ai-turn-steps.test.ts`,
  `client/tests/ai-turn-claims.test.ts`.

## Member routes (`routes/inbox.ts`, session, `/api/companies/:companyId`)

`GET|PUT /inbox-settings` (any member reads; owner/admin change — 403; a shared address on a
private folder → 400, the folder never named), `GET /inbox/status`, `POST /inbox/backfill`,
`GET /inbox/set-aside` (the member's own excluded interactions, newest first, why and by whom),
`GET /inbox/department` (unclaimed messages the member reads), `POST /inbox/items/:recordId/claim
{ expectedVersion }` (引き受ける: a reader of it; unreadable → the missing 404 before 409
`NOT_UNCLAIMED`), `POST /inbox/items/:recordId/needs-reply { expectedVersion }` (返事が要る, below), and 「連絡」1枚's
`GET /inbox/items/:recordId/contact`, `POST /inbox/items/:recordId/finish`,
`POST /inbox/items/:recordId/finish/undo` ("One contact" below), `POST /inbox/items/:interactionId/drafts/:draftId/restore`
(［戻す］, "One flow, one card"). Admin: 「来た連絡」 card on the やることの一覧 page
(`admin/src/components/advanced/intake-settings.tsx`, page 「詳しい設定 › 来た連絡の決まり」 `/advanced/inbox`).

## 返事が要る (owner decision 2026-12-03; design v2 after Codex's review)

On a row of 「AI が済ませたもの」 whose `why` is `no_reply` (`decide-list.md`), the member decides a reply is needed: one press,
no dialog, **a 返事のお願い for that message**. The AI does not judge 要る／要らない again; the message is **not moved** (stays
対応済み, `needs_reply` as the AI judged — the history), and gets no entry: the 返事のお願い's create entry (actor the member,
kind human, note 「返事が要るとしました」 `NEEDS_REPLY_NOTE`) is the record of the decision.

- **Route** `POST /inbox/items/:recordId/needs-reply { expectedVersion }` (session, `companyMember`; `inbox.needsReply`):
  records off → the 404 of records off; the inbox off → 409 `FEATURE_OFF`; a message the member does not read → the missing
  record's 404 (owners and admins alike; another company's id the same: permission matrix + `CROSS`); body; then, **in one
  `transactions.run`** (`InboxDeps.transactions`): not the member's (`assignee`; a department reader who did not take it)
  → 409 `NOT_AI_NO_REPLY`; another version → 409 `VERSION_CONFLICT` with `version`; **work made from it as the member sees it** — the one judgement
  「AI が済ませたもの」 uses too (`services/message-work.ts` `seenWorkFrom` / `memberReads`): every live `task` /
  `reply_request` linking it by `interaction`, any state (dropped included), through an allowed link (`linkAllowed`), that
  the member reads now (their reader, the type's 「使う機能」 on — `InboxDeps.typeOff` —, not a stopped connection's record),
  never capped — → 409 `ALREADY_MADE` (with `replyRequestId` when one is a 返事のお願い). Work only others read, or of a
  feature that is off, counts nowhere: the list offers the button and the press makes one (independent review: success
  vs refusal must not hint at a hidden record, and a button must work). The member's own 返事のお願い is always theirs to
  read, so a second press never makes a second one; not closed by the
  AI as 「返事は要らない」 by itself (`aiClosedAsNoReply`, `shared/core/interaction-closure.ts`, the same function
  `aiDoneOf` uses — the route never reads the list; the full ledger; **our reply re-read from `inbox_messages` here**: a reply
  that reached the thread since the list does not move the message's version) → 409 `NOT_AI_NO_REPLY`. Then the create.
  Answer `{ interactionId, replyRequestId, state, version }`. Two presses: the second sees the first's 返事のお願い
  (`ALREADY_MADE`), at the same time one waits for the other's transaction — never two.
- **The 返事のお願い**: made through the service writer with what `judge` gives one (`replyRequestBase`, one copy: the message's
  place — `placeOfRow`, never wider —, `occurred_at`, `due` = `guideline_due` = the company's 目安, links `interaction`,
  `counterpart` (名寄せ again), `bundle`); no end condition, no deadline read; `quiet` (the member pressed it). State: the
  member's 自動で進める on (`autoRunFor`) → `preparing` (the `follow-up` step drafts it); off → `open` at once, the member's
  turn (決めること ①) — a create-only state (`SERVICE_CREATE_STATES`, `core-types.ts`), never a transition, and only
  for a create that passes `createOnlyState: true` (only this route does; another create asking for `open` is refused
  `transition-not-allowed`). `judge`'s own
  creation is unchanged (its deadline, reason as note, end condition, `preparing`).
- **The AI never undoes the decision** (`actionRefusedByHistory`, consulted by the engine's `prepare`, answered like a
  wrong state `ACTION_NOT_ALLOWED_IN_STATE`): `ai_close` is refused while the 返事のお願い is in its **first** 準備中 (no
  clock `wait_over` yet) and its create entry's actor is a human — only 返事が要る makes such a one (the judgement's actor is
  the AI; a mail we sent first starts in 返事待ち). `hand_over` / `finish_prep` stay; after a reply in the thread (確かめ中) or a
  nudge's 準備中 it is any 返事のお願い. Not asked in `whoMay`: `ai_close` is `who: [ai]`, never a person's button.
- **Undo**: a create is not undoable (`undo.ts`); the app's ［取り消す］ is the 返事のお願い's own `drop` with the note
  「返事が要るを取り消しました」 at the version the press answered (anything the AI did since refuses it). The row does not come
  back to 「AI が済ませたもの」 (work was made from it, dropped included) and the route makes no second one; the 返事のお願い's
  card keeps 「やり直す」 (`reopen`).
- **The record card** of the message says 返事が要る while an open 返事のお願い the member reads links it
  (`incomingNeedsReply`, `client/shared/record-details.ts`), though `needs_reply` keeps the AI's judgement.
- **The app**: IPC `inbox:needsReply(companyId, recordId, expectedVersion)` (`contact-ipc.ts`, the session; only those
  fields leave the PC; the refusal keeps `code`, and `replyRequestId` only on `ALREADY_MADE`); the list's words and
  ［取り消す］ (while an undo runs no other row of the list can be pressed): `decide-list.md`.
- Tests: `server/tests/unit/inbox.test.ts` 「返事が要る」 (made in 準備中 / 対応中, placed like the message — owner-only and a
  department's —, due its 目安, made by her, told to nobody, the message unchanged; twice and after the undo-drop
  `ALREADY_MADE`; another member / owner / admin 404, a department reader 409; a task / reply judgement, a set-aside one,
  her own 済んだ, our reply arrived after the list, a stale version; work only someone else reads, or of a feature that is off,
  answered as the list (made), a reply draft is no work; only this route's create may start in 対応中; `ai_close` refused in the first 準備中, allowed after her
  reply and after the clock's wait-over, and for one the judgement made; `hand_over` allowed — each guard mutation-checked:
  the reader, the assignee, the rule, made work, the in-transaction reply, the place, the create-only state, the history
  rule's two conditions), the permission matrix, `client/tests/contact-ipc.test.ts`, `decide-inbox.test.ts`,
  `src/features/decide/api.test.ts`, `tests/ui/decide-inbox.spec.ts`.

## One contact (「連絡」1枚, owner decision 2026-11-28 「5番」, UX stage 2)

A 来た連絡 (`interaction`) and its 返事のお願い (`reply_request`) **stay two records** — their types, versions, actions,
`who` and ledgers are unchanged; the app shows them as one card 「連絡」 (one row in the 受け箱). The server only adds
what that card needs (`services/contact-threads.ts`, wired in `composition/inbox.ts`; contract `ContactView` …
`ContactUndoResult` in `shared/types/inbox.ts`; session routes in `routes/inbox.ts`). Additive: an older app keeps
pressing each record's own action.

- **Read** `GET /inbox/items/:recordId/contact` (the interaction, or a 返事のお願い of it): the interaction (state,
  version, 担当, `maySettle`), every 返事のお願い linking it **that the member reads** (open first: state, version, 担当,
  `due`, `guidelineDue`, `waitUntil` = 追いかけの日, `drafts` — its prepared ones and the card's own reply drafts to the
  contact still in 下書き and read by the member — and `may`, the engine's own `whoMay` for 「もう返した」 / 「終わりにする」 /
  「返事をしない」), and the やること made from it (`interaction` link) that the member reads. Everything goes through
  `recordReader`: a contact the member cannot read (someone else's owner-only one — owners and admins included —, a
  members-only one they are not on, another company's) is the missing record's 404; inside a readable one, another
  member's own やること or draft is simply absent. No body, no folder name. At most `CONTACT_READ_LIMIT` (200) linked
  records of a kind are read; beyond it the view says `truncated: true` (counted before the reader, so it says nothing
  of who reads them) instead of looking complete.
- **Finish** `POST /inbox/items/:interactionId/finish { interaction: { expectedVersion }, replyRequest: { id,
  expectedVersion, action: replied_elsewhere | close | drop, note? } }` — the card's ［返した］ (`replied_elsewhere`: the
  drafts are dropped by the existing `afterAct`), 返事待ち's ［済んだ（もう待たない）］ and 確かめ中's ［済んだ］ (`close`),
  「返事は要らなくなった」 (`drop`, note required by its type). The 返事のお願い must link this contact (else 409
  `NOT_THIS_CONTACT`; unreadable → the missing 404). Its part is that action; the contact's part is its 「済んだ」
  (`settle`) **only while it is 確認待ち** — a contact the AI judged (対応済み) is over already and stays (`unchanged`),
  any other state is not the member's to close and stays too. Both run through `recordEngine.actTogether` (records.md
  "Several changes, all or none"): every rule of each action applies (`from`, `who` — the 返事のお願い's 担当, the
  contact's 担当 —, `expectedVersion`, `FEATURE_OFF`), and **one refused refuses the whole request, nothing written**
  (the refusal names `part`). The 返事のお願い is written first in the transaction and its follow-ups run first, so the
  contact's 「済んだ」 sees no open work (the mailbox archive's rule, "Mail archived in the mailbox").
- **Twice, at the same time, already done, stale**: a part whose version is the one the card read is written; one whose
  next ledger entry is **this same action by this member as a person, still in force** (no later entry moved the state:
  an undo or a reopen since makes it stale; notes such as 「Gmail でもアーカイブしました」 do not) is `already` (a second
  press, a retry after a lost answer — the ledger entry is the "done" record, nothing written again); anything else moved it (the AI, another
  press, the thread going on) → 409 `VERSION_CONFLICT` with that part's `version` and `part`, nothing written. Two
  presses at the same time: one writes both, the other loses a compare-and-set inside the transaction and writes
  nothing (`VERSION_CONFLICT`); its retry answers `already`. One part done before by the member's own press (the old
  ［もう返した］): `already`, and the other part is done now. The answer: per part `outcome` (`done` / `already` /
  `unchanged`), the state and version now, and `version` = the entry to take back.
- **Undo** `POST /inbox/items/:interactionId/finish/undo { interaction?: { version, expectedVersion }, replyRequest: {
  id, version, expectedVersion } }`: both entries taken back by `recordEngine.undoTogether` — the generic undo's rules
  unchanged (its actor or an owner / admin, `CHANGED_SINCE`, no time limit for a person), both or neither (`part` on a
  refusal). Only a finish's entries (`settle`; `replied_elsewhere` / `close` / `drop`): any other version → 409
  `NOT_A_FINISH`. An entry already reversed is `already` (a second press). Undoing 「もう返した」 brings back the drafts it
  dropped, as before (`restoreDrafts`).
  **The version is what guards the change made in between**: the engine's `CHANGED_SINCE` compares only the entry's own
  fields with the record now (`record-engine/undo.ts`), so a change of another field (her AI moving the due) or one that came
  back to the same value (reopened and closed again on the record card) passes it — only `expectedVersion` = the record's
  latest version refuses those (`VERSION_CONFLICT`). The app sends the versions the finish answered. One exception
  (`pastQuietNotes`): when **every** entry since that version is one of the inbox's quiet notes — `archived_there`
  (「Gmail でもアーカイブしました」, written right after a 「済んだ」 once Google answered), `left_inbox_noted`, `unarchive_failed`;
  actor `INBOX_ACTOR`, no change, no state move — the undo is judged at the latest version, as for a card that saw the note.
  Anything else since keeps the card's version. The Gmail archive itself is not taken back by this undo (its notice's
  ［元に戻す］ does). Test: `contact-threads.test.ts` 「a change made in between…」, 「the inbox's quiet note…」 (the move past
  notes and "every entry since" mutation-checked; the actor / no-change / same-state conditions are a backup — only the
  inbox writes those actions, and no test can write them otherwise).
- **The 受け箱** (the app, stage 2): a contact whose reply is over but with a やること still open goes to 「確認したもの」;
  the やること stays in the list. The app computes it from this view; nothing is stored ("One contact in the app" below).
- Tests: `server/tests/unit/contact-threads.test.ts` (the view per reader — owner-only, members-only, owner / admin /
  another company as missing, another's やること and draft absent —; finish on a judged and on a 確認待ち contact; refused
  while checking and while writing — a concurrent 「済んだ」, the AI's cap — with nothing written; twice; at the same
  time; stale; a change taken back since is not `already`; her AI's same change is not `already`; one part done before; `truncated`; 「使う機能」 off; undo both, twice, changed
  since, only a finish's entries — mutation-checked), permission matrix rows + `CROSS`.

## One contact in the app (「連絡」1枚, UX stage 2 「5番」)

- **Main** (`client/electron/features/inbox/contact-ipc.ts`, registered in `main.ts` lane B; shapes and checks
  `client/shared/contact-card.ts`): IPC `inbox:contact` (the view; a 404 is `gone`), `inbox:finishContact`,
  `inbox:undoContact` — additive channels, the member's session. Only the fields the routes read leave the PC (an
  action other than `replied_elsewhere` / `close` / `drop`, a malformed id or version never reaches the server); the
  server's refusal keeps its `code` and `part`; a `may` is a button only when the server said exactly `true`; a view of
  the wrong shape is not shown. Nothing of a contact is logged. Test: `client/tests/contact-ipc.test.ts`.
- **Renderer** (`client/src/features/inbox/`, the feature imports no other feature): ports `ContactReads` /
  `ContactWrites` (`api.ts`); `contactModel.ts` (pure: the status in one line, which buttons — `contactLook` —, the
  request a press sends, what ［取り消す］ sends, the words after a press or a refusal, `contactPlace`); `contactStore.ts`
  (the contacts as last read, one store per inbox shared by the rows and the card; reads bound to the company era,
  `shared/lib/companyEra.ts`; each id shows the read that started last, also through another id of the same contact — an
  older read of its 返事のお願い never puts back what the card's read after a press replaced; **one contact's ids are one
  group** — the interaction and each 返事のお願い one shown read answered for: when any of them answers the missing 404 (taken
  off 「この人たちだけ」, someone's owner-only one, removed) every id of the group becomes `gone` at once and no read
  already on its way may put it back, so the contact's title is shown by no id, row or card — Codex review of UX stage 2:
  the 返事のお願い kept showing it; `contactStore.test.ts`); `contactPress.ts` (a press and its undo, era-bound:
  an answer after a company change or a sign-out says nothing and reads nothing); `hooks/useContacts.ts` (the reads
  start from the subscription, no effect); `components/ContactCard.tsx` (props in: the store, the ports, `nameOf`,
  `onOpenTask` / `onCheckDraft` / `onOpenRecord`, and `renderMessage` / `renderReply` composed by AppShell — it knows no frame; `useInboxSlot` puts it in
  the middle's inbox tab, region 「連絡」, `notifications.md` "Working
  through the inbox"). **「連絡」 is no feature of its own** (owner decision 2026-11-28): the inbox feature declares two
  destinations (`features/inbox/destinations.ts`, `INBOX_DESTINATION` / `CONTACT_DESTINATION`), and 連絡 is the same list
  narrowed to 連絡・メール (`notifications.md` "The inbox in the destination frame").
  With `onFinished` (the inbox) a finish that was written hands the list an undo of exactly that finish (the same
  versions, `pressUndo`, era-bound) and the next row takes the card's place; the list's ［取り消す］ says the undo's words
  (the Gmail line included) and shows the contact again. Without it the card says what happened and offers ［取り消す］ itself.
- **Buttons follow `may` only** (owner decision 11/28): 返事が要る / AI が下書き中 → **the reply box in the card** (small-fix
  memo 51, below; `contactLook(…, draftsInline)` → `replyBox`) — the first draft as the box, or an empty box when there is
  no draft (owner 2026-12-02) —, whose ［送る］ is the main press, with ［ほかで返した］ (`replied_elsewhere`) beside it; in the
  inbox's rows (no card) ［返した］ without a draft; a draft → no ［下書きを確かめて送る］ in the card; without `renderReply` the older button opens the mail draft's own card, which alone sends; in the inbox it keeps the contact's row — 「4 / 8」,
  ［前の件］［次の件］ — and once sent or thrown away the next row comes, `contact-card.spec.ts` 「the draft opened from a contact…」) with ［ほかで返した］ beside it (one press, the draft not sent; small-fix memo 52: not hidden in 「…」);
  返事待ち ［済んだ（もう待たない）］ and 確かめ中 ［済んだ］ (`close`); 「…」 ［返事は要らなくなった］ (`drop`) is **one press with no
  dialog**: the app sends the note 「返事は要らない」 (`NO_REPLY_NOTE`; the type still requires a note on `drop` and the server
  keeps refusing one without), and ［わけを書いて返事をしない］ beside it in 「…」 asks for the reason for whoever wants to write
  one (small-fix memo 52 / records critique #17: never ask why by default). The record card's 返事のお願い has ［もう返した］ as
  its own button beside ［終わりにする］ (`RecordDetails.tsx` `ReplyRequestActions`). A button whose action the server did not allow is not drawn; someone else's open 返事のお願い is one read-only
  line (「田中さんが返します（期限 12/2）」, the name from the task list's members through AppShell, else 「ほかの人」). The card
  acts on the first open 返事のお願い the member may finish. ［取り消す］ after a press sends both entries
  (`undoRequestOf`: the contact's only when its part was written) at **the versions the finish answered**, never ones read
  later: the engine's undo takes back the entry's own fields only when nothing moved the record since (`expectedVersion`
  = its latest version; `CHANGED_SINCE` compares only the entry's own fields, so a change that came back to the same
  value, or one of another field, would pass it) — a change by another person or the AI in between refuses the undo
  (`contact-card.spec.ts` 「［取り消す］ after someone else changed…」). A quiet note written after the answer (the inbox's
  「Gmail でもアーカイブしました」) also moves the version: the server's contact undo passes over such notes alone
  (main-bound server PR, "One contact" above); every refusal says 「どちらも変えていません」 / 「どちらもそのままです」
  (both or neither); a press that did not reach the server (or whose answer was lost) says to check what is shown and
  offers ［もう一度送る］ — the same request; the server answers `already` for a part it wrote, with the entry to undo — and
  an undo not reached keeps ［取り消す］; two clicks before the next draw are one press; every press reads the contact again,
  answered or not. **After ［取り消す］ of a contact ACB archived in Gmail** (owner decision 2026-11-29: Gmail is not put
  back) the words add 「メールは Gmail でアーカイブされたままです」 — decided from the server's ledger only: IPC
  `inbox:contactArchived(companyId, interactionId, afterVersion)` reads `GET /records/item/:id/history` with the session and
  `archiveStays` (`client/shared/contact-card.ts`) looks for an `archived_there` by `INBOX_ACTOR` after the finish's own entry
  and not taken back; asked only when the contact's part was in the undo; not known → no line. Tests:
  `contact-ipc.test.ts`, `contactPress.test.ts`, `contact-card.spec.ts` (`?contact=archived`). ［経緯を見る］ (was ［詳しく見る］) opens the 来た連絡's record card, where its 経緯 is. **A 確認待ち contact with no 返事のお願い of
  the member's** (owner decision 2026-12-04: it could not be dealt with in place) shows ［済んだ］ (`settle`) as the main
  button and ［やることにしない］ (`drop`) beside it, both gated by the view's `interaction.maySettle` (the server's `whoMay`;
  the type's `drop` has the same `from: [unsure]` and `who: [assignee]`) — `unsureButtons` in `contactModel.ts`. They go
  through **the record page's channels** (`tasks:act` at the version the card read, `tasks:undo` of the entry it made —
  `entryVersion`, else the read version + 1; `actOnContact` / `undoContactAct` in `api.ts`, `pressAct` / `pressActUndo`
  in `contactPress.ts`, era-bound), not `finish`: the server's words on a refusal, ［取り消す］ after, the next row through
  `onFinished` with that undo. No server change. Test: `contactModel.test.ts` 「a 確認待ち contact…」. Any other contact
  with no 返事のお願い has no button here (the record card keeps its own).
- **The message and the reply on the card** (small-fix memo 51, owner 2026-12-01: the card showed only a title and a
  button): top to bottom the title, **the message that came** (`features/threads/components/ContactMessage.tsx`, composed
  by AppShell as `renderContactMessage` → `ContactCard` `renderMessage`: `threads:get` of the 連絡 — the same read as the
  record card's 元のスレッド, `outbound-mail.md` "Replies": read now with the member's own connection, the server's 404 for
  anyone who may not read the 連絡 draws nothing, not readable now → the server's sentence why; the other side's newest
  message (`incomingMessageOf`, never the member's own reply) with sender, time, subject and text, the rest of the thread
  opened in place; **nothing stored, nothing logged**, no new route or column), then 返事 with **the reply box**
  (`renderContactReply` → `ContactCard` `renderReply` → `features/chat/components/ContactReply.tsx`, keyed by the 連絡's id).
  With a draft, **the draft as an editable reply box** (`PreparedMailCard replyBox`: the body edited where it is shown, ［送る］ the one
  primary button — a changed body is saved as a new version first and the send carries that version's hash, so what the
  box holds is what goes; the server's send checks are unchanged; a draft changed elsewhere meanwhile (the AI) → an untouched box shows the new text, an edited one is kept and the member told, never the old text sent unseen — the server refuses a stale edit (`VERSION_CONFLICT`) without the draft, so the card reads it again (`outboundMail:get`); ［宛先・件名を直す］ and ［捨てる］ beside it, 「送ったメールは取り消せません。」 under them; what the confirm step warns of still goes through it (`replyNeedsConfirm`: 「返事を待つ」 offered, more links than before, a file, an address written to for the first time), as does an earlier send on the same source), ［ほかで返した］
  and 「…」 as before, then the やること and ［経緯を見る］. **With no draft** (返事が要る, or AI が下書き中 — the AI still
  preparing, failed or never asked; owner 2026-12-02: the card had only ［返した］ and 「…」) **an empty box the member writes
  in**: where it goes first — Slack 「元の Slack のスレッドに、あなたとして返します。」; mail 「宛先」 checkboxes of the thread's
  people (IPC `outboundMail:replyRecipients` → `POST /outbound-recipients { interactionId }`, source `thread` only) with
  **only the sender of the other side's newest message ticked** (a reply, not a reply to all; matched by address from
  `threads:get`, nothing ticked when not found; `replyDefaults`, `client/shared/outbound-mail.ts`) and 「件名：Re: …」
  (`replySubject`); the people not readable → the server's sentence and no box —, 「AI が返事の下書きを作っています。…」 while
  `preparing`, the textarea, ［送る］ (disabled while empty, busy, or a mail with no 宛先), the 「取り消せません」 line and a quiet
  ［AI に相談する］ (［この件を相談する］'s `chat.openAbout`: the consultation about the 連絡 opens, else a new one waits for
  the member's words — never 「相談する」's first message, Codex review; nothing is sent). **Typing writes nothing to the server.** ［送る］
  makes the member's own draft with exactly the typed text (IPC `outboundMail:createReply` → the session route
  `POST /outbound { interactionId, body, toRefs?, subject? }`, the one the AI's drafts take; main lets only those fields
  leave, `outbound-mail.md` "Replies") and **the same press sends that draft through the mail card** (`MailDraftCard`'s
  `ReplyBoxHandle`: only the draft named by id and hash, a synchronous latch against a second press; a new reply counts
  its links from 0, so a link typed in, a first-time address, an earlier send go through the confirm step) — no new send
  path, every send guard is the draft's. A create refused or not reached keeps the text in the box with the server's
  sentence; a send refused stays on the made draft (a second ［送る］ there sends it, no second create). **An AI draft
  arriving while the member types never replaces their text**: the box keeps it and says 「この連絡の返事の下書きがあります」
  (neutral: the view does not say who made it — it may be the member's own after a lost create answer), ［送る］ sends
  their words, and ［下書きを使う（いま書いた文は消えます）］ switches to the draft's box (its text shown before any send). Two drafts may
  then exist; the server's `onReplySent` moves the 返事のお願い exactly as for an AI draft's send. Sent (known result) or
  thrown away → the contact is read again and the next row comes (`onFinished(null)`: nothing to take back). Tests:
  `contactModel.test.ts` 「drafts shown in the card…」 and 「no draft yet…」, `tests/contact-message.test.ts` (the message;
  only the newest sender ticked), `tests/outbound-mail-tools.test.ts` 「a reply written on the card…」 (session, only body /
  refs / subject leave), `server/tests/integration/threads.test.ts` (a Slack reply the member wrote listed as the contact's
  draft and moving the 返事のお願い), `contact-card.spec.ts` (the message and the box, the edited text is what is sent with
  the new version's hash, the 404 draws no message, a reading turned off says why; no draft: the typed text is the draft
  made and its hash sent, Slack body only, the confirm step for a link / first-time address, an AI draft arriving keeps
  the text, a create not reached keeps it, people not readable → no box) — mutation-checked.
- **The same reply box on the record card** (owner 2026-12-03: the new 受け箱's 決めること opens the record card, which
  showed 元のスレッド but no box): a 来た連絡's or a 返事のお願い's record card draws, under 元のスレッド, exactly the box this
  card shows, and only when it would show it — `features/inbox/components/RecordContactReply.tsx` reads the contact
  (`inbox:contact`, its own store, read again when the record card reads a newer record) and draws the box when
  `contactLook(…, draftsInline)` gives `replyBox` (the member's own 返事のお願い in 返事が要る / AI が下書き中); someone else's,
  none, 返事待ち and later, or a contact gone / failed → the thread alone; until the contact's first answer nothing is
  drawn, so a draft is never editable in the thread's list and then moved into the box (edits lost; Codex review). AppShell's one `renderContactReply`
  is handed to both (`src/app/recordSource.tsx` `renderRecordSource`, which composes the inbox's part with the threads'
  `RecordThreadPanel`; no feature imports another); ［送る］ is the same path (the member's own draft, then that draft's
  hash). The draft the box shows is not listed again in the thread's 返事の下書き (`RecordThreadPanel` `inBox`). Not on a
  やること's card (its contact is not even read). Test: `record-thread.spec.ts` (the box on both cards and its send, the AI's
  draft not twice, the thread waiting for the contact, no box for someone else's / none / 返事待ち, no read for a やること —
  mutation-checked).
- **One row** (`model.ts`): a notice about an `interaction` or a `reply_request` whose contact the store has read becomes
  the row `contact:<interaction id>` (`asContact`: source 「連絡」, the contact's title, `openContact`); its badge is the
  card's status; a contact whose reply is over with a やること open is put in 「確認したもの」. The contacts read are the
  ones the newest notices name (`contactsToRead`, ≤ `CONTACT_ROW_READS` 30, read again when a newer notice about the
  record comes — its version is the stamp —, and each time the card opens); until a contact is read its notices keep
  their own rows as before (offline included). **A read that failed is not counted as read** (Codex review of UX stage 2:
  its stamp stayed asked, so the rows never became the contact until a new notice): its stamp is forgotten and the same
  names are asked again when the PC is back online (the window's `online` event) or the panel opens again
  (`useContacts`' `again`, from `useInboxSlot`) — only the failed ones are read, never on a timer, never per draw
  (`contactPress.test.ts` 「a first read that failed…」, `contact-card.spec.ts` 「…back online…」). No new count, kind or
  server call per list beyond these reads.
- **A contact gone is no row at all** (Codex review after #940): the server already leaves a record the member can no
  longer read out of `/me/notifications` (`notifications.md` "Read access is checked when read"), but the notices on
  screen were read before — they still name its records with the title the server showed then. So a notice whose record
  the store holds as `gone` (`rowContact` → `'gone'`, `inboxView`'s `ContactsOfRows`) makes **no row of any kind**:
  not the contact's, and not the plain notice row it would fall back to (no 「見られなくなりました」 row either; only the
  card that was open says 「この連絡は見つからないか、見られなくなりました。」 without a title). It counts nowhere and
  「すべて確認した」 does not mark it; nothing is marked read for it. The store's `onGone` then asks main to read the
  notices again now (IPC `notifications:refresh` → the watcher's `refreshNow`: the company on screen only; it answers the
  state of a look **started after the ask** — a look already on its way runs once more first — and `NO_NOTICES` when no
  such look got an answer: offline, an older server, signed out, another company). **What that read still names is the
  server's to show** (independent review: a 返事のお願い the member still reads must not vanish for the session): each id
  of the gone group that the answer lists is forgotten (`lift`; its notice's own row comes back with the server's title for
  it — never through the contact's view), unless a newer read wrote that id since or the era or company changed; the ids it
  does not list stay `gone`. A read that got no answer (`NO_NOTICES`: offline…) is asked once more at the store's next `want` (back
  online, the panel shown again, a new notice; never on a timer). Nothing is read again for a lifted id (no loop: a new
  notice about it reads it as usual).
  Tests: `contactStore.test.ts` 「a contact gone after the notices were read…」, 「…asks for the notices again…」, 「the notices
  read again after the 404…」, 「a read of the notices that did not happen…」, 「an older read of the notices landing after a second 404…」, 「the notices not read
  again (offline) are asked once more…」; `client/tests/notifications.test.ts` 「「read
  again now」…」 (only a look started after the ask, never what was kept, never another company); `contact-card.spec.ts`
  「taken off the contact's 「この人たちだけ」…」 (新着 and 確認したもの, `#refreshes`) — mutation-checked.
- Tests: `src/features/inbox/contactModel.test.ts` (buttons by state and `may`, the draft's main button, both parts in
  one request and both entries in the undo, the refusals' words, the place), `contactPress.test.ts` (a press, an undo
  and a read answered after a company change show nothing; the newest read wins), `contactStore.test.ts` (one id's 404 takes the whole contact's
  views with it, also against a read on its way), `model.test.ts` (one row, 確認したもの,
  what is read), `tests/ui/contact-card.spec.ts` on `tests/inbox-ui.html?contact=own|draft|preparing|waiting|other|made|conflict`
  (`&channel=slack`, `&risky=first`, `&create=offline`, `&people=off` for the box with no draft;
  one row, only the allowed buttons, the draft, the box with no draft, one press ends both and ［取り消す］ brings both back, the refusal,
  確認したもの) — mutation-checked.

## Core types (`shared/core/core-types.ts`, reserved versions)

- `interaction` v5 (additive over 4): implements `request` too (確認待ち is a person's turn in
  「あなたの番」); fields above plus `requested_by`, `waiting_on`, `due`; `channel` adds `chat`;
  states `unsure` (確認待ち), `unclaimed` (部署の番), `excluded` (やることにしなかった, final);
  actions `set_aside` / `ask_person` (`who: [ai]` — `received` is the AI's turn), `confirm`,
  `drop`, `take_up` (the assignee). `SERVICE_TRANSITIONS` rows for the inbox's moves.
- `interaction` v6 (additive over 5; owner FB #20, 2026-11-04: 「来た連絡で話が決着したらどうする？」 — a
  確認待ち message could not be closed): **「済んだ」** (`settle`, `unsure` → `handled`, `who:
  [assignee]`: never the AI, never another reader; a non-reader gets the missing record's 404) and the
  field `settled_by`, which the engine fills with the person acting (`ACTOR_ARGS`, `records.md`; a
  value naming anyone else → `BAD_VALUE`). It marks what the member closed, so the app's
  今日終わったこと lists it (never what the AI judged); the thread going on (`continued`, handled →
  received) clears it. ［元に戻す］ is the generic undo of that entry (its actor only, nothing changed
  since); `drop` stays the app's ［取り込まない］. Only from 確認待ち: `received` is the AI's turn (it
  judges within minutes; a person's close there would race its 返事のお願い), and 部署の番 has no
  assignee and no screen yet. **An open 返事のお願い is not ended by it** (the engine does no
  cascades; 「もう返した」 is that record's own action, above): the card says so and points there — or, from 「連絡」1枚,
  the member ends both in one press ("One contact": the two actions named by the caller, all or none).
  Tests: `inbox.test.ts` 「済んだ」 (who, the mark, undo, cleared when the thread goes on —
  mutation-checked), `intake-core.test.ts` (6 additive over 5: `INTERACTION_V5_TEXT`).
- `interaction` v7 (additive over 6; owner FB #19): state `replied` 「返事のあとを確かめる」 with the AI's
  `finish_reply_check` (`who: [ai]`: what makes it 「AI の番」; the reply-check route makes the move as
  the service) and the assignee's `check_myself` (自分で確かめる: a person's way out); `SERVICE_TRANSITIONS`
  handled → replied → handled. Tests: `intake-core.test.ts` (7 additive over 6: `INTERACTION_V6_TEXT`).
- `interaction` v8 (additive over 7; owner decision 2026-11-05): `left_inbox` 「受信トレイから外れた」
  (届いた / 確認待ち → 対応済み, `who: [system]`: only the inbox, through the service writer — no member,
  admin or AI; "Mail archived in the mailbox"). Its label 「受信トレイから外れた（自動）」 says it is not a
  button: an app released before v8 lists every action in its command palette and may show it there;
  the server refuses it (403 `NOT_ALLOWED` 「この操作をする権限がありません」), nothing changes. Its entry and `archived_there` are undoable by the
  record's assignee (`UNDO_BY_ASSIGNEE`). Tests: `intake-core.test.ts` (8 additive over 7:
  `INTERACTION_V7_TEXT`), `inbox-archive.test.ts`.
- `interaction` v9 (additive over 8; owner decision 2026-11-27 「AI の毎日の操作」): 「済んだ」 (`settle`) has
  `ai_on_request: [assignee]` — the member's own AI in their turn, with their setting on, `settled_by` still the member
  (`records.md` "The AI at the member's request"); never `drop`. `INTERACTION_VERSION` moves the records at startup.
  Tests: `intake-core.test.ts`, `record-types.test.ts`, `inbox.test.ts` 「her own AI in her own turn (interaction 9)」.
- `reply_request` v1 (返事のお願い): implements `request`, `prepared`, `outside_event`; states
  preparing → open → waiting_reply ↔ checking → closed / dropped. v2 (B4, additive): the
  assignee's 「もう返した」 (`replied_elsewhere`, from every open state → closed). The AI ends one only here
  (`ai_close`, `who: [ai]`, from preparing / checking, `close_reason`); the person's `close`,
  `drop`, `reopen`, `resume` are the assignee's; `await_reply` (assignee or AI). Follow-up on
  `wait_until` is B5. v4 (additive): the origin link `task` (もとのタスク: the やること a mail we sent
  first came from). v5 (additive; owner report 2026-11-05: a request sat in 「AI が確かめている」 after the
  member's reply, with nothing to press): the assignee's 「終わりにする」 (`close`) from **every open state**,
  準備中 / 確かめ中 — the AI's turn — included. The AI never has it (`who: [assignee]`) — except, since v6, the
  assignee's own AI at their request (`ai_on_request: [assignee]` on `close` and `replied_elsewhere`, `records.md` "The AI
  at the member's request"; never `ai_close`'s judgement nor `drop`); a check that was
  running and writes after the close is refused (its `from` no longer holds, and the version moved).
  ［取り消す］ is the generic undo of that entry. The record card offers it (`tasks-ui.md` 「A 返事のお願い's
  card」). Tests: `inbox.test.ts` 「終わりにする」 (who, the AI's late writes refused, undo, 準備中),
  `intake-core.test.ts` (5 additive over 4) — mutation-checked.
- `task` v8: link `interaction` (もとの連絡), additive. A promise to wait for uses `waiting` /
  `wait_until` as before.
- The service writer may now create an owner-only record (`personalOwner`, a member; not with a
  folder) directly in a state the initial one may move to (`state`), and stay quiet (`quiet`).

## Tests

`server/tests/unit/inbox.test.ts` (notification mails of connected services: each kind left out
only under its condition — Google's only while Google serves the role, an invitation by its Sender,
Slack's only for a member whose grant reads, a plugin's only by declaration — a person at
google.com kept, nothing written, counts only in the log; mutation-checked; owner-only and unreadable / unlisted / untold for CC, other
members, owner, admin; CC / several To / shared address / internal / free mail / bulk per
setting; once per id; no body stored; thread continuation, automatic reply, a reply to another
member; member reply per setting and never naming a non-reader; judgement: due from the 目安 past
a holiday or the stated deadline, owner-only reply request, only the owner's AI, a person's
「やることにする」 wins; the AI's title only over 「（件名なし）」, only on the judging owner's own
message, ≤ 60 (mutation-checked); a chat sender by name only; a task the AI makes from a message always has a due — the stated one kept,
else the 目安 past public and company holidays, none made up for other creates (mutation-checked); B4: the item view is the owner's alone and a reply request answers its
message and purpose, a task counts only when it names the
message, 名寄せ at judgement, the member's reply discards drafts / handles an unjudged message /
stops a reply request being made, a Slack DM's unthreaded reply within 3 days, 「もう返した」 is
the person's; owner FB #19 (mutation-checked): her Sent mail found by the poll moves the 返事のお願い and
drops its draft, another member's sent mail moves nothing unless it went to her (To / CC), a mail only claiming a member's From moves nothing (B-M3), her reply makes
the tasks from that message her AI's check listing only her own open ones, the reply check refuses
anything else before writing and never completes a 確かめてから task, `done` completes as her AI with
her notice and her undo, `open` notes 「返事は済み」, with 自動で進める off the note alone; polling: first connection, 7-day read-back, the gap shown to its member
only, `not-connected` keeps the window, no role → nothing, connected once when ready (a
throwing check holds nobody up), the overlap catches mail listed late, a source's limit is a
gap; companies apart), `server/tests/unit/google-mail-inbox-source.test.ts` (Gmail's pages
oldest first as pointers that `threads.ts` reads, the window's edge, failure = not-connected,
the limit's `readFrom`; the Sent label as `outgoing` with References, once when in both labels, a
failing Sent list = not-connected, one cap across both lists), `server/tests/integration/google-inbox.test.ts` (the server clock
connects a member who allowed 受信を読む and takes only later mail, as `gmail:` pointers, no text),
`server/tests/unit/notification-senders.test.ts` (address / `@domain` match, Sender only where
declared, the plugin declaration's `notification_senders`, only an installed / on / unchanged /
not-stopped connector counts), the Google integration test also delivers a Gemini note and an
invitation via Google Calendar (left out, every read `format=metadata`, nothing stored),
`server/tests/unit/intake-core.test.ts` (settings validation and defaults, routing order, the
window's 7 / 8 days, the versions additive, only `reply_request` lets the AI end it), permission
matrix rows (lane B) + `CROSS`, `company-scoped-sql.test.ts`, `admin-contract.test.ts`.

## Not yet

- Wired: `roles` = lane A's `connectorRoles`; Slack's signals (`connectorsLane.onSlackSignal`)
  become chat messages through `slackSignalMessage` (`composition/inbox.ts`: ids
  `<channel>:<ts>`, the thread root as reference, no text). Gmail: `googleMailInboxSource`
  (`services/google-mail.ts`, registered by `wireCoreConnectors` → `wireInboxLane`) lists the
  INBOX and SENT labels since the window (every page, at most `INBOX_POLL_MAX` per poll across
  both, oldest first; `messageId` = the Message-ID header else `gmail:<id>` (differs per mailbox),
  `references` = References + In-Reply-To, pointers `gmail:<id>` / `gmail:<thread id>`); the server clock (`server-clock.ts`
  `pollInbox`) runs `pollCompany` for each company with records on, yielding between members.
  Not yet: mail a filter files past the inbox (or archived before the next poll) is not seen. The
  history read that closes archived mail ("Mail archived in the mailbox") could also take it in:
  `users.history.list` with `historyTypes=messageAdded` from the same cursor names every message
  added since (also the ones filed past INBOX or archived within the 5 minutes); intake would then
  read each one's metadata as today, decide by its labels (not SPAM / TRASH; a filter's label, not
  only INBOX) instead of `labelIds=INBOX`, and keep `checked_until` only as the fallback when the
  cursor is too old (404) — a wider intake, so not done without the owner (2026-11-05). A Sent mail with neither In-Reply-To
  nor References (a new mail in the same Gmail thread) is matched by thread only to the member's own 来た連絡 ("Was it
  answered"). Each Gmail call of the poll is one
  AI-action-log line (`google:gmail.messages.*`), like the member's AI reading mail.
- 「今後も無視」 per sender, 引き受ける notices to the department, handing an unsure message to
  another To member (moves `personal_owner`), the app's screens (A4) beyond the card's ［済んだ］ /
  ［取り込まない］ (`tasks-ui.md`): 部署の番 and 「やることにしなかった一覧」 have no screen in the app yet.
- A task's own wait (`WAIT_OVER.task` → `preparing`) runs as lane C's `task-wait-over` step
  (`ai-turns.md` "A task's wait that is over").
- Sent-mail receipts (`outbound-mail.ts`) still start in `received`, now an AI-turn state with no
  assignee (nobody's turn); A4 may create them `handled`.
