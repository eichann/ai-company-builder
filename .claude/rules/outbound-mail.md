---
paths:
  - "shared/core/mail.ts"
  - "shared/types/outbound-mail.ts"
  - "server/src/services/outbound-mail.ts"
  - "server/src/routes/outbound-mail.ts"
  - "server/src/ports/outbound-mail.ts"
  - "server/src/adapters/sqlite/outbound-mail.ts"
  - "server/src/lib/mail-message.ts"
  - "server/src/lib/mail-body-retention.ts"
  - "server/tests/integration/outbound-mail.test.ts"
  - "server/tests/unit/mail-message.test.ts"
  - "client/shared/outbound-mail.ts"
  - "client/electron/features/outbound-mail/**"
  - "client/src/features/chat/components/MailDraftCard.tsx"
  - "client/tests/outbound-mail-tools.test.ts"
  - "client/tests/outbound-mail-attachments.test.ts"
  - "client/electron/records/mail-attachments.ts"
  - "server/src/routes/mail-attachments.ts"
  - "client/tests/mail-draft-card-ui.*"
  - "client/tests/ui/mail-draft-card.spec.ts"
  - "server/src/services/threads.ts"
  - "server/src/routes/threads.ts"
  - "shared/types/threads.ts"
  - "server/src/ports/chat.ts"
  - "server/tests/integration/threads.test.ts"
  - "client/shared/threads.ts"
  - "client/electron/features/threads/**"
  - "client/src/features/threads/**"
  - "client/src/app/recordSource.tsx"
  - "client/tests/threads-ipc.test.ts"
  - "client/tests/record-thread-ui.*"
  - "client/tests/ui/record-thread.spec.ts"
  - "shared/core/source-slots.ts"
  - "server/src/services/source-slots.ts"
---

# Outbound mail (milestone 4 G8: お礼メールを確かめて送る; the type is 「送るもの」)

The member's AI drafts a mail in the consultation; the app draws the draft as a card; the member
presses 「確かめて送る」, sees everything once more and sends it from their own Gmail. Design 節目4
§1-6, §3-5, §3-7, §4-2 … §4-5, §5-2 (`gmail.send` only), §9 q8 / q9, §11 (no reader AI: the
consultation AI drafts through a tool). Sending reaches outside and cannot be undone, so the
server is the gate: **only a person's session sends, only the version shown, only to addresses
still at their source**.

## Verified recipients (`services/outbound-mail.ts` `collect`)

A draft is about a meeting record (`meetingId`) and/or a まとまり (`bundleId`: a record of any type
implementing `bundle`, e.g. a 案件) the member may read (a meeting's `bundle` link is taken along).
The core names no business type (records.md "Core interfaces"). Its recipients come only from,
read fresh on every call:

| source | where | label |
|---|---|---|
| `calendar` | the meeting's attendees outside the company's domain (`minutes.meetingAttendees`, the minutes' calendar event re-read from Google with the member's own permission — only for the minutes' assignee or an attendee, `minutes.md`; internal = the Google client's domain + the author's) | カレンダーの参加者 |
| `hubspot` (`CONTACTS_SOURCE`) | the まとまり's contacts in its outside system, from any connector that can provide contacts (declares the object `contact`: `plugins.md` "A deal's contacts"): the declared `get` of the linked object with its contacts' association, then each contact's `get` (`plugin-import.ts` `recordContacts`, read through the connector's wire). Only for a deal the member may read, imported through the current connection, by a member in the connection's read scope (`plugins.readAllowed`). Nothing is stored. The stored value keeps its first spelling (a wire value: refs hash it, released apps read it); the service names it only as `CONTACTS_SOURCE` | HubSpot の連絡先 |
| `member` | the company's members (for CC), the author left out | ACB のメンバー |
| `typed` | an address a **person** typed for this draft (`POST …/recipients`, session only; `normalizeEmail`, a name without line breaks or `<>"`) | あなたが入力 |

Each is offered as a `ref` = `r` + 24 hex of sha256(author | minutes | deal | source | address)
(`typed|<draft>` for typed ones): stable for the draft's context, meaningless elsewhere. A draft
names recipients by ref only; a ref resolves only to an address a source offers now (or one already
in the current version, for an edit that keeps it). The AI's tools take refs only (the schema
refuses an address field), so **an address the AI wrote is never offered** (400
`RECIPIENT_NOT_OFFERED`). A source that cannot be read is reported (`unreadable`) and offers
nothing. 「この宛先に送るのは初めてです」 = an external address whose domain no earlier *sent* mail
of the company went to (`outbound.sentDomains()`).

**Checked again after every await** (authorization review follow-up, 2026-12-13): the calendar and the contacts each
hand back the right they were read with (`still`: `minutes.attendsNow` with the role read again; `recordContacts`'s
read scope and record), and `collect` asks every one after its **last** await — a source whose right was lost while
another was read offers nothing and is reported `unreadable`. `recipients` then reads the context again for the member
as they are now; `draftRecipients` reads the role, the draft itself (still readable), the draft (still theirs, same meeting / まとまり) and what it is about
again — anything gone → 404, nothing of the sources. Tests: `tests/integration/outbound-mail.test.ts` 「the meeting
stops being theirs while the calendar is read…」, 「a source whose right is gone by the end of the reads…」, 「a draft's
candidates: what it is about no longer read…」 (mutation-checked).

**Round 3** (authorization review follow-up): the company's members and the typed addresses are read after `collect`'s
last await (the thread included). `collect`'s `still(chosen)` (`recipientsStill`: the sender still a member, each
chosen source's right, each chosen member still one) is asked by a draft's write after its awaits
(`draftAfterAwait`: the AI's token, the role, the recipients — 401 / 404 / 409 `RECIPIENT_GONE`; a create also reads
its context again) and by the send's `beforeSend` after the token refresh (409 `RECIPIENT_GONE`, nothing sent).
`sentDomainsFor` reads the role now. A mail sent while its sender was removed is recorded as sent, but the answer is
the ordinary missing one (nothing of the draft; test 「a sender removed while Gmail answers…」). The calendar's `still` also asks the member's own Google permission
(`calendarGrantNow` → `googleClient.callableNow`: client on, member, grant active, calendar scope). Tests:
`outbound-mail.test.ts` 「the member's calendar permission revoked…」, 「rights asked again after the last await」
(mutation-checked; the members-after-the-thread order has no discriminating test — the harness has no mail reader —
and is held by the inventory test).

## Drafts and versions

- Record `outbound_message` (「送るもの」, version 5; server only, `records.md`), created / changed
  only through the service writer; folder = the まとまり's (else the meeting's, the 連絡's, the
  task's) folder — but when the 連絡, meeting, task **or まとまり** is owner-only or members-only the
  draft is seen by no more people than it (`placeOf` → `restrictedPlaceOf`, `records.md` "Other
  records made for a まとまり"): owner-only → the author's alone, a list → that list (several lists:
  who is on all of them now), whatever folder the others have — so a draft made only from an
  owner-only / members-only まとまり (`bundleId`) is never company-wide (it was, until 2026-11-20); the
  author not among them → 400 `MAIL_PLACE_REFUSED` (only possible when a source changed meanwhile);
  `requested_by` / `assignee` = the author; fields `subject`, `payload_hash`, `payload_version`,
  `channel: email` | `slack` (one type for every channel; Slack replies: "Replies" below),
  `slack_thread`, `expects_reply`, `reply_wait_until` ("Waiting for their answer"); links
  `bundle`, `meeting`, `interaction` (the 連絡 it answers), `task`. The outbound
  tables keep their column names `minutes_id` / `deal_id` (the port calls them `meetingId` /
  `bundleId`).
- Every change is a new version: the canonical content (`mailContentCanonical` — From = the
  member's ACB email, which G3 requires the Google account to be; To / CC addresses, subject,
  body; NFC, `\n`; nothing trimmed) in `fixed_payloads` (owner kind `outbound_message`,
  `services/fixed-payloads.ts` `fix`, its hash), its recipients (ref, address, name, source) in
  `outbound_mail_versions`, the record's fields — in one transaction (all or nothing).
  `mailContentProblems` decides what is refused (400 `MAIL_INVALID` + `problems`). Plain text, plus
  up to 3 PDFs on a new mail ("Attachments" below).
- Only the author sees or changes a draft: anyone else, another company's id or a missing one
  answer the same 404 `MAIL_NOT_FOUND`. A stale `expectedVersion` → 409 `VERSION_CONFLICT`. Every other road to
  its record too (review 2026-12-13 #7): a `draft` / `discarded` `outbound_message` is read by its author alone in
  search, counts, the item, the hub, 気づき… (`records.md` "Records read by the people they concern"); **once a send
  of it started** — a `sending` / `sent` / `unknown` row in the send ledger, whatever its record's state (an accepted
  send whose record move failed, an unknown send whose draft was later put away) — it is read at its place: the same
  sends 「すでに〇〇さんが送りました」 / 「送ろうとしました」 name, so their ［開く］ always opens (`withStartedSend`).
- Tests of the draft's place: `server/tests/integration/bundle-place-leaks.test.ts` (a draft of an
  owner-only / members-only まとまり by a person and by the AI: anyone else gets a missing record on the
  detail and its history and finds it in no query, 探す, 「あなたの番」 or 見られる人),
  `server/tests/unit/record-members.test.ts` (the sent mail's やりとり keeps that place; a members-only
  meeting and a members-only まとまり → who is on both; `restrictedPlaceOf`) — mutation-checked.

## Sending (`POST /outbound/:id/send { hash }`, a person's session only)

The card may also be drawn outside its consultation — とまり's 「頼んだこと」 under the request whose handed consultation made
it (`chat-and-agents.md` "A handed consultation's cards"): there it shows the draft as the server holds it now, never the
copy the history kept, and every card of a draft refused because it moved meanwhile reads it again. Everything below is
what makes a press from either place count once.

In this order, nothing sent unless all pass:
1. records on, the author's own draft, state `draft` (else 409 `NOT_DRAFT`);
2. the hash equals the current version's (record and fixed payload), else 409 `CONTENT_CHANGED`
   「内容が変わりました。もう一度確かめてください。」 with the current draft; a version with files also
   needs `attachmentsShown` naming exactly its files (else 409 `ATTACHMENTS_NOT_SHOWN`, "Attachments");
3. through the role メールを送る (`MailSender.senderAccount`, `connector-roles.md`): the member's
   Google grant is active with `gmail.send` and メールを送る not turned off (409
   `GOOGLE_FEATURE_OFF` `feature: mail`; no usable connector → 503 `GOOGLE_UNAVAILABLE`
   `no-connector`) (else 409 `GOOGLE_CONSENT_NEEDED`,
   `needsGoogleConsent: 'mail'` — the card offers 「メールを送る許可」 = G3's
   `google:connect(['mail'])`), and its account is the draft's From (else 409 `FROM_CHANGED`);
4. every recipient is still at its source right now (only the sources the version uses are
   read): unreadable → 409 `RECIPIENTS_UNVERIFIABLE` 「…確かめられないため送れません…」;
   gone → 409 `RECIPIENT_GONE` + `goneRefs`; both sentences name the sources as 「カレンダー」 and
   each connector that can provide contacts by its display name (`contactSources` =
   `plugins.contactProviders`, `plugins.md` "The outside system's name");
5. each attached file is read again from storage and must match the version (size, sha256, `%PDF-`),
   else 409 `ATTACHMENT_CHANGED`; then, in **one transaction with no `await`** (`claimSend`, both
   channels): the draft is **read again** — steps 3 and 4 awaited Google and the sources, and
   meanwhile it may have been edited or discarded (SEND-1, 2026-11-22) — and must still be a
   `draft` (else 409 `NOT_DRAFT`) with its content still there (retention may erase it meanwhile: else
   404 `MAIL_NOT_FOUND`) and the version and hash the person confirmed (else 409
   `CONTENT_CHANGED` with the current draft); **one send per source** ("One send per source" below: 409
   `ALREADY_SENT_FOR_SOURCE` unless a reason was given); and the
   send row (`outbound_sends`, outcome `sending`, with the source's key) is written **before** Gmail
   is called — at most one live send per draft (`startSend`), else 409 `SEND_IN_PROGRESS`. From
   that row on the content is fixed (`acceptedSend`): an edit or a file change is refused while the
   draft's last send is `sending` (409 `SEND_IN_PROGRESS`) or `sent` / `unknown` (409 `NOT_DRAFT`,
   pointing to 「捨てる」) — checked again inside its own transaction (`newVersion`), so one that
   began before the send and awaited its sources is caught too. A discard is refused only while
   `sending`: a record left `draft` beside a `sent` / `unknown` row (its move after the answer
   failed, or a stop between `not_sent` and the row's settling) can be neither edited, resolved nor
   sent again, and 「捨てる」 is its way out — nothing is sent again and the row keeps its outcome, so
   the history still shows the mail went or may have gone (as discarding an `unknown` mail always
   could). The result of the send moves the record from the version read in that transaction;
6. the RFC 2822 message (`lib/mail-message.ts`: UTF-8, RFC 2047 subject words ≤ 60 characters,
   base64 body, From = the version's, To / Cc from the version; it throws on anything that is not
   one plain address or a subject with a control character — no header injection) →
   `googleClient.request` Gmail `POST /gmail/v1/users/me/messages/send { raw }` (with files:
   `multipart/mixed` through the media upload, "Attachments"), **never retried**
   (G3: writes are not retried; every Google switch is checked there: operator stop, company
   client off, vault, membership, grant, scope);
7. 2xx → record `sent` (`sent_at`, `provider_message_id` = Gmail's id), the retention clock starts,
   and an `interaction` (やりとり) on the まとまり (`SERVICE_RECEIPT_TYPES`: channel `email`, title /
   summary = subject, `counterpart_text` = recipient **domains** only, `source_ref` `gmail:<id>`,
   placed like the mail record itself — the まとまり's folder, else the meeting's / 連絡's / やること's
   place, owner-only / members-only kept; never wider than the mail, so a department task's mail
   outside any まとまり is not company-wide (audit B-M2, `outbound-mail.test.ts` "a department
   task's mail outside any まとまり"); links `bundle` and, when the まとまり links a 相手 the sender reads, `counterpart`). 4xx / 429 / not sent → stays `draft` (409 `SEND_REFUSED` / 503
   `GOOGLE_UNAVAILABLE`). A lost answer or a 5xx → `unknown`
   「届いたか分かりません。Gmail の送信済みを確かめてください。」 (a Slack reply: 「…Slack のスレッドを確かめてください。」,
   "Words by channel and state"); ACB never decides such a send by itself — 受信を読む takes in the member's inbox and
   sent mail (`inbox.md`), but an `unknown` send is never matched against it — so the person answers
   `POST …/resolve { sent }`: true → `sent`, false → `draft` (sending again is a new 「確かめて送る」).

The AI emergency stop does not block a person's send (design §4-5); the Google stops do. It
does stop the AI's drafting: every record token is refused while the company's AI is stopped
(403 `ACB_STOPPED`, `records.md`).
`POST …/discard` (draft / unknown → `discarded`) is the person's too.

Test of step 5's re-read: `outbound-mail.test.ts` 「SEND-1」 (the service with its awaits held open by
deferred promises: a recipient taken off or the body edited during the account check / the source
read → `CONTENT_CHANGED`, nothing sent, no send row; the body erased meanwhile → nothing sent;
discarded during either → `NOT_DRAFT`; an edit that began before the send and ends after it was
accepted → refused, the confirmed version left; while `sending`, edit and discard refused; a record
left `draft` beside a `sent` / `unknown` row → no edit, no second send, discard works and the row
stays; record and send both `unknown` → discard works; a Slack reply edited during 返事を送る's check →
`CONTENT_CHANGED`, nothing posted; a double press → one mail) — mutation-checked: the content re-read,
the state re-read, the content present, `newVersion`'s check, `acceptedSend`'s `sent` / `unknown`,
the discard's `sending` check and its allowing `sent` / `unknown`, the Slack path's re-read, the
record version read at the claim.

## Daily send limit (owner decision 2026-12-14, audit 2026-12-05)

A member starts at most `MAIL_DAILY_SEND_LIMIT` sends (default 300, `lib/config.ts` `mailDailySendLimit`:
a whole number 1–100000, anything else 300 — never unlimited) per **company day** — 0:00 to 0:00 in the
company's time zone (`timeZoneOf`, as the job proposals; Japan by default, `DEFAULT_COMPANY_TIME_ZONE`).

- Counted in `claimSend` (the one transaction every send passes, mail and Slack reply alike), after the
  source gate and before the send row is written: `outbound.sendsStartedSince(user, dayStart)` counts the
  member's `outbound_sends` rows of this company started since the day began, **any outcome** (each was an
  attempt that may have reached someone; a `not-sent` counts too; index `idx_outbound_sends_user_day`). So the count is the stored rows: a restart,
  a second server process or a retry changes nothing; another member's or another company's sends never count.
- At the limit: 429 `rate-limited`, `code: 'DAILY_SEND_LIMIT'`, `limit`, `sentToday`, `resetsAt` (the next
  company midnight, ISO), `Retry-After`, and `error`
  「今日は 300 回送ろうとしました（届かなかったものも数えます）。1日に送れる回数を超えるため、明日 0:00 からまた送れます。何も送っていません。」
  — it counts attempts, so it never says they were all sent (audit 2026-12-17 H07; the field keeps its wire name `sentToday`) —
  nothing sent, no send row, the draft stays `draft`. A press on a draft whose send is live (`sending` / `sent` / `unknown`)
  still answers 409 `SEND_IN_PROGRESS` first, so the card reads it again rather than saying nothing was sent. Released cards show a status < 500's `error` as is
  (`ipc.ts` `call`), so no app change is needed. The AI never sends (it drafts), so nothing changes for it.
- Tests: `outbound-mail.test.ts` 「the daily send limit」 (an injected clock on a far-future day: a row at exactly 0:00 counts, the 300th goes, the 301st is
  refused with the text and nothing sent; yesterday's rows, 田中's and another company's do not count; a Slack
  reply is refused at the limit; 23:59:59 still refused, 0:00 Japan opens again) and
  `tests/unit/mail-daily-send-limit.test.ts` (the setting) — mutation-checked: no check, `>` for `>=`, the
  member and company filters, a UTC day, no day start, `>` for the day start's `>=`, no live-send answer before the limit, mail-only counting; the setting's bounds, fractions and
  fallback.

## A send left half-done (a crash, a restart, a restore)

The send row is written `sending` before Gmail / Slack is called and its result after (step 5–7). A process that
stops in between (a crash, a deploy, a restore of the database) leaves it `sending`: sending again answers
`SEND_IN_PROGRESS`, `discard` too, and `resolve` wants `unknown` — nobody could finish it.

- **The server clock** (`interruptedSends` → `outboundMail.settleInterrupted`, every company with records on, ~30 s
  after start and every 5 minutes): a send still `sending` more than `SEND_INTERRUPTED_AFTER_MS` (15 minutes; a live
  send waits ≤ 30 s for each answer's start) → its record `draft` → `unknown` (action `send_unknown`, actor
  `acb:clock`, note 「送っている途中でサーバーが止まったため、届いたか分かりません」) and then the row → `unknown` (reason
  `interrupted`). The card then shows 「届いたか分かりません…」 and the person answers 送られていた／送られていなかった
  (`resolve`), as for a lost answer. **Never re-sent**, and nothing is asked of Gmail. Both channels (mail, Slack reply).
- Record first, then the row: a stop between them is finished by the next pass (the record already `unknown`). A record
  that cannot move (someone changed it, records / the feature off) is left for the next pass.
- **Never sent after it was made `unknown`**: the 15 minutes bound only the time to an answer's start of each call,
  not a token refresh or a body read, so the mail send asks `beforeSend` (`MailSender.send` option → the Google
  client's check right before the request leaves, after any token refresh): still this send's `sending` row, else
  nothing leaves (`not-sent`, and the send answers `unknown`). The Slack reply has no refresh before its post.
- A late answer of a send already made `unknown` changes nothing: `finishSend` settles only `sending` and returns
  false, and the send then answers `unknown` (`lateAnswer`) without moving the record, a receipt (やりとり), the retention
  clock or a waiting — both channels; the person decides.
- Like any `unknown` send (a lost answer), one made `unknown` here still counts for "One send per source" (owner
  decision 2026-11-24): another member's send on the same source is stopped with 「…送ろうとしました（届いたか分かりません）」
  and goes with a one-line reason; once settled 送られていなかった it no longer counts.
- A `sending` row whose record is gone or no longer a draft (nobody can answer for it) is made `unknown` too, so it
  never stays in the way of newer ones (500 per company and pass, oldest first); one whose record cannot move yet
  (changed meanwhile, the feature off) waits for the next pass, logged once per reason and pass.
  The 「返事を待つ」 day chosen at that send is not kept (it was never written): 送られていた starts no waiting.
- Test: `outbound-mail.test.ts` 「a send left half-done」 (before: no way out; after the clock's pass: `unknown`, the
  ledger's clock entry, a send within the bound untouched, nothing sent, a second pass changes nothing, 送られていた; an
  answer arriving after the clock's pass makes no sent state and no やりとり; cut off during the token's refresh → never
  leaves; a discarded draft's row leaves `sending`) — mutation-checked: the bound, the record move, the row, the clock's
  wiring, the late-answer gate, the pre-send check and its pass-through in `google-mail.ts`, the orphaned row (mail;
  the Slack reply's gate is the same code shape, untested).

## Who reads a sent mail (「送ったメールを見られる人」, owner decision 2026-12-13)

A per-company setting for who reads an `outbound_message` once a send of it started (`sending` / `sent` / `unknown`
in `outbound_sends`). Drafts stay their author's alone ("Records read by the people they concern", `records.md`);
received mail is never narrowed by it (below). Words and levels: `shared/core/mail-visibility.ts`.

| Level (`MAIL_VISIBILITY_LEVELS`) | Label | Parties | Other readers of the place |
|---|---|---|---|
| `place` | 案件のメンバー全員 | the whole mail | the whole mail (as before 2026-12-13) |
| `parties_notice` (**default**, `MAIL_VISIBILITY_DEFAULT`) | 当事者だけ（チームには送ったことだけ） | the whole mail | a stub: who sent it, when, the channel (`MAIL_STUB_FIELDS`); title 「メールを送りました」, no subject, body, address, attachment or reason |
| `parties` | 当事者だけ | the whole mail | nothing: the record does not exist for them |

- **Parties** = the sender (`requested_by`) and the members whose ACB account email (`normalizeEmail`) is in To or CC
  of a version whose send started (`outbound.startedSendRecipients`). Owners and admins are **not** parties by role
  (stub under B, nothing under C), as with members-only records. Readers of the place only: To / CC never opens a
  place to someone who cannot read it.
- **One rule, at read time** (`mailReading(level, party)`; `services/approval-access.ts` `concernedReadingOf` with
  `MailReadingDeps { visibility, emailOf }` from composition): every road that already asked `recordReader` gets it —
  search, counts, a record, the hub, history, back links, the AI's tools, notices, the contact card, the inbox, the
  push signal. A change applies to past mail at once; nothing is copied or stored per mail. `reader.record(row)` is
  true only for a full reader; `reader.stub(row)` for a stub reader. A road that can show a stub (`records.ts`
  `readDetail` / `query` / `neighbours`, `record-find.ts` hits and hubs, `record-engine/history.ts`) accepts it and
  reduces the summary (`RecordSummary.reduced: true`, `reducedNotice`; history: entries with no note, change,
  attachment, decision or receipt); every other road (notices, the contact card, the inbox, the push signal,
  `recordReaders`) shows nothing — a forgotten road shows too little, never too much. Counts and limits are taken
  after the rule. A stub is never found by text, nor by a filter or sort on a field it does not show.
- **The 「やりとり」 of a sent mail** (the interaction made at send, with the subject as its title) is read by its
  mail's rule: `outbound_mails.receipt_id` ties them (`setReceipt`, **in the receipt's own transaction**: never a
  receipt without its tie; a failure writes neither and the send stays sent). A sent mail whose receipt is not tied
  (before the column, an older build, a crash before the shared transaction) is found again **at every startup** by
  `migrateMailVisibility` — Gmail's message id as `source_ref`, else the send's time; never an interaction already
  another mail's receipt. Every `interaction` (`MAIL_RECEIPT_TYPE`) is asked of the
  rule (`asksRule`), so **a road that hands in no rule reads no 「やりとり」 at all** (default deny, like approvals and
  mails): message-work and identities hand in the rule; a new road that forgets it shows too little, never a sent
  mail's subject (`tests/unit/record-access-default-deny.test.ts`). `BY_PLACE` still asks the place alone.
- **What is made from it** (`MAIL_DERIVED_TYPES`: a `reply_request`, which copies the 「やりとり」's subject into its
  title — the 返事待ち of 「返事を待つ」 (`inbox.awaitOwnMessage`), or one made when their answer came) is read exactly as
  the 「やりとり」 it links to (`interaction` link); also default deny. Its stub's title is 「送ったメールの返事のお願い」
  (`mailStubTitle`). A task made from a message is written by its maker, not copied: by the AI, the member's own (`records.md` "Where the AI puts a request"); by a person, where they put it.
- **Received mail is its recipients' alone** (owner decision 2026-12-13; audit F01 2026-12-17): their reply continues the
  sent mail's 「やりとり」 (one per thread, inbox.md), and from then on its title and the AI's reasons may come from their
  words. So once a received message is on it (`inbox.receivedOn`: an `inbox_messages` row with direction `in`), the
  「やりとり」 (and what is made from it, its 返事待ち) is read **in full only by a member the reply reached** — its reporter
  and the members in its To / CC, or another mailbox that reported the same message (`inbox_message_reached`,
  `inbox.addReached` / `reachedOf`; older rows: a received message's `reporter_id`) — whatever the level, and by
  **everyone else at most as a stub** (the sender and the sent mail's other parties too, and every reader of the place
  under A; nothing where the mail itself shows nothing). One rule, `receiptReading(asMail, reached, received)`
  (`shared/core/mail-visibility.ts`), applied in `concernedReadingOf`, so every road above gets it. A 「やりとり」 with only
  our own message on it (「返事を待つ」) reads as its mail. **One exception, for work**: a 返事のお願い whose assignee is the
  viewer (the sender's own 返事待ち) is read in full by them although the reply did not reach them — it is theirs to finish,
  and their own AI reads the thread only with their own mailbox (Codex review of F01); the 「やりとり」 itself stays a stub
  for them. The sent mail itself (`outbound_message`) is unchanged. Test: `outbound-mail.test.ts` 「their reply is its
  recipients' alone」, 「a reply that did not reach the sender」 (mutation-checked).
- **「初めての相手」** (`firstTime` on recipients) counts only the sends the asker reads in full (`sentDomainsFor`):
  a send kept from them by the setting never shows through as 「この相手には送ったことがある」.
- **The mail's own API follows the setting** (`openable` in `services/outbound-mail.ts`): `GET /outbound/:id` (also
  the AI's `/records-ai/outbound/:id`) and `GET /outbound/:id/attachments/:sha256` answer a mail whose send started
  to whoever reads it **in full** by the same rule — the To / CC members under 当事者だけ, the place's readers under
  案件のメンバー全員 —, read-only (every write keeps `ownDraft`: the author's). A stub reader, a non-reader and anyone
  but the author of a draft get the same 404.
- **The setting**: `GET|PUT /api/companies/:companyId/mail-visibility` (`routes/mail-visibility.ts`,
  `services/mail-visibility.ts`; table `mail_visibility_settings`, handle `mailVisibility`; no row = the default,
  for companies made before too). Owners / admins only (403 `MAIL_VISIBILITY_FORBIDDEN`); a bad body 400. A wider
  level (`mailVisibilityWidens`: C→B, B→A, C→A) without `confirmWiden: true` → 409 `MAIL_VISIBILITY_CONFIRM_WIDEN`
  (`MAIL_VISIBILITY_WIDEN_CONFIRM` 「これまでに送ったメールも、案件のメンバーに見えるようになります」), nothing saved;
  narrowing saves at once. Every change → `permission_history` action `mail-visibility`, detail `{ from, to }`, in
  the save's transaction. Admin console: 詳しい設定 › 「送ったメールを見られる人」
  (`admin/src/app/companies/[id]/advanced/mail/page.tsx`; widening opens the confirm, cancelling sends nothing).
- Tests: `server/tests/integration/outbound-mail.test.ts` 「who reads a sent mail」 (each level × sender / CC member /
  other reader of the place / non-reader on the item, the mail's own API, its 「やりとり」, text search, a type listing, the count, history,
  notices, the contact card, the AI's item and query; the stub's fields; the duplicate-send answer under B and C;
  owner / admin only, widen needs the confirmation, history; the backfill at every startup; the receipt and its tie
  together; the 返事待ち per level; their reply read by a member it reached, and by a party it did not reach only as a stub under
  every level (F01); 「初めての相手」 per level — mutation-checked), `admin/tests/mail-visibility.test.tsx`, the permission matrix and admin contract rows.

## One send per source (owner decision 2026-11-06, design 「出どころの枠」 §10 order 1)

Two attendees could each send the client a thank-you mail. Sending reaches outside, so it is
**not hard-blocked**: the earlier send is shown and a one-line reason lets it go.

- **The source** (出どころ, `shared/core/source-slots.ts` `resolveSource`, read through
  `services/source-slots.ts` `sourceOfRecord` — the one module approvals use too): a **follow-up
  round** first — the draft's `task` link or a record linking it as `prepared` (a 返事のお願い's
  nudge) whose type has a clock (`WAIT_OVER`) and whose newest clock `wait_over` is newer than its
  last move into the waiting state; key `follow-up:<record>@<that entry's version>`, so a nudge
  (催促) never meets the thank-you mail or the reply it follows up, and a later round is a new
  source — else the draft's **meeting**, else its **連絡** (`thread`: one reply per thread, Slack
  replies too). None of these → no source, exempt: **a mail linked only to a まとまり (a 案件, a
  プロジェクト), or to nothing, has no source** — no check, no reason needed, sent as before (owner
  decision 2026-11-06: on one deal people send many different mails — a proposal, a quote another
  day — and "already sent for this deal" would stop every one).
- **At the send** (both channels, right before the send row, no `await` between): the sends on the
  same source key that are `sent`, `sending` or `unknown` (`outbound.sendsForSource`, by anyone, the
  draft's own left out; a send settled 送られていなかった is `not-sent` and never counts) and that the
  **sender may see** — they read the source record **and** that mail's record, through `recordReader`
  (`slots.heldBy`; owner decision B: one they cannot read is neither mentioned nor a reason to stop
  them; since 2026-12-13 see below for a send the sender cannot read). The first one found — one that went or is going out before an `unknown` one — → 409
  `ALREADY_SENT_FOR_SOURCE` with `alreadySent { messageId, by, byName, at, kind, message, unknown? }`
  (contract `MailAlreadySent`; `message` 「この会議のお礼メールは〇〇さんが MM/DD HH:MM に送りました」,
  Japan time, `shared/core/mail.ts` `alreadySentText`: 連絡への返事・この件の催促 by kind, 「あなた」 for
  the sender's own). Nothing is sent, no send row. `at` is when that send started (or finished, for
  one that went out straight away), never when someone settled it.
- **An `unknown` send counts** (owner decision 2026-11-24; it did not before): a lost answer, a 5xx,
  or a send the clock made `unknown` ("A send left half-done") may have reached the client, so it
  stops another member's send on the same source like a sent one — still **not a hard block**, a
  one-line reason lets it go. Its sentence never says it went: 「この会議のお礼メールは〇〇さんが MM/DD
  HH:MM に送ろうとしました（届いたか分かりません）」 (`triedToSendText`, the same kinds and 「あなた」), with
  `alreadySent.unknown: true` (additive: released apps show `message` / `error` as is, and 「…（届いたか
  分かりません）。それでも送るときは、アプリを新しくして…」 reads right). Settled 送られていた → the row is
  `sent` and reads 送りました; settled 送られていなかった → `not-sent`, no longer counted. A discarded
  record whose send stayed `unknown` still counts (it may have gone). Slack replies use the same gate.
- **To proceed**: the same send with `resendReason` (1–200 characters, one line, NFC-trimmed:
  `resendReasonOf`; anything else → 400 `RESEND_REASON_INVALID` before anything is read). The
  reason is kept on the send row (`resend_reason`) and as the ledger note of the `send` (or
  `send_unknown`; 「送られていた」 copies it) entry. Each send row keeps its `source_key`
  (`migrateOutboundSendSources`, additive, nullable; rows from before have none and are never
  matched).
- **Released apps** (the compatibility choice): the gate applies to every request — there is no
  capability flag an older app could leave out. An app that knows no 「それでも送る」 gets the 409
  and shows its `error` as is: the sentence + 「それでも送るときは、アプリを新しくしてから、理由をひとこと
  書いて送ってください。何も送っていません。」 (`ALREADY_SENT_OLD_APP_TEXT`). So nothing is ever sent a
  second time without the person having seen the first; an older app cannot send it at all until
  updated.
- **The AI** is not stopped from drafting: `POST /outbound`'s answer carries `alreadySent` (only a
  mail the member may see), and `mail_draft_create` tells the AI the sentence and to have the member
  look at it. The AI never sends.
- **The card** (`MailDraftCard`, confirm step): on the 409 it shows 「先に送られたメール」 — the
  sentence, ［開く］ (`record.open` on the other mail's record, readable by the sender), 「送る前に、先に
  送られたメールを確かめてください…」 and the box 「それでも送る理由」; 「それでも送る」 stays disabled until a
  reason is written, 「送らない」 closes the step. IPC `outboundMail:send`'s 6th argument
  (`resendReason`; main lets only `isResendReason` leave) and the failure's `alreadySent`
  (`readAlreadySent`: a record id and a known kind, else dropped).
- **A send the sender may not read** (「送ったメールを見られる人」 = 当事者だけ, owner decision 2026-12-13): `heldBy`
  decides by place (`BY_PLACE`) that an earlier send exists; the sender is then told who and when only if they read
  that mail in full or as a stub. Otherwise the 409 carries `alreadySent { messageId: null, by: null, byName: null,
  at: null, kind, hidden: true, message }` with 「この会議のお礼メールは、すでにほかのメンバーが送っています（だれが・いつ・何を
  送ったかは表示できません）」 (`alreadySentHiddenText`; the same for an `unknown` send) — the least that still stops a
  double send: it says only that the source already has one. A reason still lets it go. The card shows no ［開く］
  and asks 「二重に送らないよう、本当に送るかを考えてください…」 (`MAIL_WORDS.alreadySentAskHidden`). A released app's
  `readAlreadySent` needs a record id, so it reads no earlier send and the card shows the 409's `error` as a notice:
  the hidden sentence + `ALREADY_SENT_OLD_APP_TEXT` (「それでも送るときは、アプリを新しくして…何も送っていません。」) —
  no crash, nothing sent; it cannot send on that source until updated.
- Not yet: sends made before the column are not matched (no backfill).

Tests: `server/tests/integration/outbound-mail.test.ts` 「one send per source」 (the second sender
sees who and when, passes only with a reason kept in the ledger and the send row; an older app's
`{ hash }` gets the 409 and nothing leaves; two presses at the same moment → one mail; a sender who
cannot read the earlier mail is neither told nor stopped; a nudge is its own source, one per round;
two mails of the same まとまり only both go without a reason — each mutation-checked: the gate, the
claim reader, the follow-up round, an `await` between the check and the send row, a まとまり taken
as a source; 「a send whose result is unknown counts too」: stopped with the unknown sentence and
`unknown: true`, goes with a reason, settled false → not counted, settled true → 送りました at the
send's time, a sent one named before an unknown one, an unreadable unknown mail neither told nor
stopping — mutation-checked: `unknown` in `sendsForSource`, the sent-first choice, the sentence,
the flag, the time),
 `server/tests/unit/source-slots.test.ts` (the order, the key, the sentence and the
reason; `triedToSendText`), `client/tests/outbound-mail-tools.test.ts` (only a one-line reason leaves main; a malformed
`alreadySent` never reaches the card), `client/tests/ui/mail-draft-card.spec.ts` (the earlier send
shown, sent only with the reason written).

## Replies into the same thread (stage 3 A4)

A 来た連絡 (`interaction`, `inbox.md`) is answered where it came from, and its thread is shown on
the card without the server keeping it.

- **A meeting time with the reply** (owner decision 2026-12-16, `inbox.md` "A meeting time the AI chose for a reply"): the
  AI's create / update of a reply (mail or Slack) may carry `schedule: { date, start, end }` (the free-slot tool's `chosen`;
  a person's, a new mail's, a malformed or unusable one → 400 `MAIL_INVALID`). It is part of that version's fixed content
  (`schedule` in the canonical text, only when given: the hash she confirms covers it) and shown on the card
  (`OutboundMailView.schedule`); a person's edit or an AI update without it makes a version without one. The send's
  `ReplySent.schedule` is the sent content's.

- **元のスレッド** (`services/threads.ts`, `routes/threads.ts`, contract `shared/types/threads.ts`):
  `GET /api/companies/:companyId/threads/:recordId` (session, `companyMember`) for an interaction
  or a record linking one (`interaction` link: a 返事のお願い, a task). The member must read the
  record **and** the 連絡 (`recordReader`; an owner-only 連絡 is its owner's — another member, the
  company's owner / admins: the same 404 `THREAD_NOT_FOUND` as a missing record). The pointer is
  the 連絡's `thread_ref` (`gmail:<thread id>`, `slack:<channel>:<thread ts>`), else its
  `source_ref` (`threadPointerOf`); a Slack DM 連絡 that newer DM messages joined (`inbox.md` "One flow, one card") is read
  message by message, the newest `DM_FLOW_READ_MAX` (5) put in time order, and its reply goes under its newest message
  (`dmFlowPointers` / `replyPointerOf`, `services/threads.ts`). Read now with the **viewer's own** permission through the
  roles: `MailReader.getThread` (Gmail `users.threads.get`, the newest 20, 8,000 characters each)
  or `ChatReader.thread` (`ports/chat.ts`; Slack `conversations.replies` with the member's token,
  `slack-connector.md`; its text plain — mentions as `@name` — and drawn as text with only
  `*bold*` bold). Not readable → `unavailable { reason, text, allow }` (`not-connected` /
  `turned-off` say where to allow it). Also lists the member's own reply drafts to the 連絡.
  **Nothing of a thread is stored or logged** (test: marked texts in no table, no log line).
- **「（社外）」** (owner decision 2026-12-03: since a Slack Connect guest's self-chosen name is shown, someone outside
  could take a colleague's name): each message carries `external?: boolean` (additive: an older app ignores it, an
  older server sends none and nothing is marked), decided by the server **from what the sender cannot choose, never the
  name**: chat — the author's workspace is not the company's (`ChatMessage.external`, Slack's `team`; Slack not saying →
  absent); mail — the From address is neither a member's own (free mail too) nor of the company's domains
  (`inbox.insideAddress`: `companyDomains` of the intake settings and members, `inbox.md`), and a From without an
  address is outside. (A forged From of a company address is the mail system's matter — SPF / DMARC —, not ACB's.)
  The app draws 「（社外）」 after the sender's name as its own element (`OutsiderMark`, `data-outsider`; never on the
  member's own message) on 元のスレッド and the 連絡's card; the AI reads `・社外の人` on the message's own `---` line
  inside the thread block (ACB's framing: the other side's `---` lines are quoted and names stay on one `From:` line)
  and, after the block, one sentence of what the mark means (`THREAD_OUTSIDER_NOTE`, `inbox.md`). Tests:
  `threads.test.ts` 「（社外）」, `client/tests/outside-text-entry-points.test.ts`, `threads-ipc.test.ts`,
  `ui/record-thread.spec.ts`, `ui/contact-card.spec.ts` — each guard mutation-checked.
- **A reply draft**: `POST /outbound { interactionId, … }` (session or the AI's token). The
  interaction must be readable; its まとまり is taken along; link `interaction`. Place: an
  owner-only / members-only 連絡's (or まとまり's) reply keeps that place (as every draft, above), else
  the まとまり's / meeting's / 連絡's folder. No thread pointer → 409 `THREAD_UNKNOWN`.
  - Mail: recipients from the thread (source `thread` 「スレッドの相手」: From / To / CC of its
    messages in the member's own mailbox, the member left out; re-read before sending like every
    source); the reply headers are fixed with the draft (`MailReplyHeaders` in the canonical
    content, so the hash covers them): Gmail `threadId`, `In-Reply-To` = the thread's newest
    Message-ID, `References` (≤ 20, each `MESSAGE_ID_RE`; `lib/mail-message.ts` throws on
    anything else). Thread unreadable at drafting → 409 `THREAD_UNREADABLE`. A draft made before
    replies keeps its canonical text (no `reply` key).
  - Slack (`channel: slack`): body only (≤ 4,000), no recipients (400 if any), no subject; the
    thread (`slack_thread`, `chatReplyCanonical`) fixed with it.
- **Sending** is the same person's 「確かめて送る」 (hash, send row first, never retried, `unknown`
  → 送られていた／送られていなかった). Mail: `MailSender.send(…, { threadId })`, our own
  Message-ID `<acb.<send id>@<domain>>`. Slack: `ChatSender.replierAccount` (返事を送る granted and
  on, else 409 `SLACK_CONSENT_NEEDED` `needsSlackConsent: 'reply'` / `SLACK_FEATURE_OFF`; none →
  503 `SLACK_UNAVAILABLE`), the account still the draft's From (`FROM_CHANGED`), then one
  `chat.postMessage` with `thread_ts` as the member; `provider_message_id` = its ts.
- After a reply leaves, **no new やりとり** (one per thread): `outboundMail.onReplySent` hands the
  inbox the company's own message in that thread (`replyAsIncoming`, `composition/connectors.ts`;
  `outgoing`, references = the 連絡's own message id), which moves its 返事のお願い as for any
  reply of ours (`inbox.md` "The thread went on").
- **The app**: the task card's source slot (`src/app/recordSource.tsx`, lane A) draws
  `RecordThreadPanel` (`src/features/threads/`) for an `interaction`, `reply_request` or `task`:
  `threads:get` (main, `electron/features/threads/ipc.ts`: the session stays in main; anything
  but a record id never leaves; the server's 404 → `none`, the panel draws nothing) — the thread
  (who wrote what, the member's own marked 「あなた」, someone outside the company 「（社外）」) or why it cannot be read, then each reply
  draft through the mail card (`PreparedMailCard`). The card draws a Slack draft as body only
  (「元の Slack のスレッドに、あなたとして返します。」; editing changes the body only; no recipients
  or subject). On an `interaction` / `reply_request` card the 「連絡」1枚 reply box follows the thread when that card would
  show it, and the draft it shows is not listed twice (`inbox.md` "The same reply box on the record card"). The AI's `mail_recipients` / `mail_draft_create` take `interactionId` (`toRefs`
  and `subject` only for a mail).
- **The 連絡's card** (`inbox.md` "The message and the reply on the card", small-fix memo 51) reads the same
  `threads:get` for the message at its top and draws the reply draft with `PreparedMailCard replyBox`: the body is edited
  in place and ［送る］ saves a changed body as a new version (`outboundMail:update`, body only) and sends with that
  version's hash — one press, since recipients, subject and the text are all on the card. The confirm step still comes
  for what it warns of (`replyNeedsConfirm`, `client/shared/outbound-mail.ts`: 「返事を待つ」, more links than before, files,
  an address written to for the first time) and for an earlier send on the same source. A stale edit's
  `VERSION_CONFLICT` carries no draft: the card reads it again (`outboundMail:get`) and shows the change before any send.
  **With no draft** the card has an empty box the member writes in (`ContactReply`): IPC `outboundMail:replyRecipients`
  (`POST /outbound-recipients { interactionId }`) and `outboundMail:createReply` (`POST /outbound { interactionId, body,
  toRefs?, subject? }`) — additive channels, the session in main; a malformed 連絡 id, ref or length never leaves, and
  nothing but those fields does (no address, meeting, まとまり, task or 「返事を待つ」). ［送る］ makes the draft with exactly the
  typed text and the same press sends it through `MailDraftCard` (its id and hash; links counted from 0, so the confirm
  step still comes for what it warns of). Tests: `client/tests/ui/contact-card.spec.ts`, `client/tests/outbound-mail-tools.test.ts`.
- **The member's AI** reads the same thread with its record token: `GET /api/records-ai/threads/:recordId`
  (`aiReads`; a read token is enough), the same rules (the member reads the record and its 連絡; the
  same 404). Inside a business plugin step's run the role is asked first (`connectorRoleRefusal`:
  `mail.read` / `chat.receive` by the 連絡's channel); a step that does not declare it → 403
  `NOT_IN_STEP` and nothing is read. The inbox's AI turns (B4) and follow-up (B5) read threads here.

Tests: `server/tests/integration/threads.test.ts` (fake Google + fake Slack: owner-only, the
switch, the Gmail thread / headers / recipients, the Slack thread_ts and 返事を送る off, nothing
stored or logged), `server/tests/unit/mail-message.test.ts` (reply headers, injection, old hashes,
v4 additive), permission matrix + `CROSS`; `client/tests/threads-ipc.test.ts` (ids, the 404 shows
nothing), `client/tests/ui/record-thread.spec.ts` (the thread, a Slack reply body-only, confirm
then the hash shown, an unseen 連絡 shows nothing).

## Waiting for their answer (「返事を待つ」, owner decision 2026-11-03 「①」)

A new mail **we send first** (not a reply to a 連絡, not Slack, and only while the inbox feature is on —
`OutboundMailDeps.inboxOn`, `records.md` "Features on and off": `offersAwait`) may wait for the
other side's answer; from then on the inbox's usual machinery (`inbox.md` "The thread went on",
"Following up") catches their reply or their silence. Nothing is sent by itself; the server runs
no AI.

- **The AI's mark**: `mail_draft_create` / `mail_draft_update` take `expectsReply` (field
  `expects_reply`, outbound_message v5; a non-boolean → 400; ignored for a reply). Absent = no:
  drafts of older apps / from before are unticked. `taskId` (a やること the member reads; its まとまり
  is taken along, link `task`) names the task the mail is for (the consultation's task); a task
  whose `prepared` links the draft counts too (`taskOf`).
- **The view** (`awaitReply`, only where offered): `expected` (the mark), `defaultUntil` = the
  3rd business day after now (`shared/core/mail.ts` `awaitReplyDefault`: weekends, Japanese
  holidays, the company's own `companyHolidays`), `chosenUntil` (the day chosen at the send, else
  null). An older server sends no `awaitReply`: the card offers nothing.
- **The card** (`MailDraftCard`, confirm step only): 「返事を待つ（来なければ 〇月〇日（〇）の朝に知らせる）」,
  pre-ticked from `expected`, and 「知らせる日」 (a date input, today at the earliest; a stored card's
  default already past → the member picks). After the send: 「相手の返事を待っています（…）」.
- **The send**: `POST …/send { hash, awaitReply?: { until } }` (IPC `outboundMail:send`'s 4th
  argument; main lets only `{ until: YYYY-MM-DD }` leave). Checked with the body, before
  anything leaves: not offered → 400 `AWAIT_REPLY_NOT_OFFERED`; not a day, before today, more than
  180 days ahead → 400 `AWAIT_REPLY_DATE`. A send that fails waits for nothing. `{ hash }` alone
  (released apps) waits for nothing, as before.
- **After a confirmed send** (or `unknown` → 「送られていた」: the day is kept on the record as
  `reply_wait_until` at `send_unknown`, cleared by 「送られていなかった」): the sent mail's
  `interaction` additionally keeps our Message-ID (`message_id`, `<acb.<send id>@<domain>>`) and
  the Gmail thread (`thread_ref`), is placed like the mail record (as every receipt: never wider
  than the mail; no record → no receipt),
  is the sender's (`assignee`) and starts `handled` (nobody's turn). Then
  `outboundMail.onAwaitingReply` → `inbox.awaitOwnMessage` (`composition.ts`): our message is
  registered in that interaction's thread (`inbox_messages`, direction out) and a 返事のお願い is made
  straight in 返事待ち: assignee / requester = the sender, `wait_until` = the picked day
  `T09:00` (`awaitReplyWaitUntil`), `waiting_on` 「〇〇さんからの返事」 (the first To's name, else
  「<domain> の方からの返事」: no address on a shared record), a fixed `end_condition`, placed
  like the interaction, links `interaction`, `bundle`, `counterpart` (the まとまり's, else 名寄せ of
  the first To), `task` (reply_request v4, origin; only a task the sender reads).
- **The task** (choice for 「③」): the task is **not** put into 返事待ち (a task's own wait has its
  own clock and follow-up step — two clocks would nudge twice — and the task may be someone
  else's or in a state without `wait`). The 返事のお願い links it: the task card's
  「つながっているもの」 shows it (the inverse link), and when their reply moves it to `checking` the
  task's assignee is told too (`reply_arrived`, only when they can read the 返事のお願い).
- Slack: there is no way to start a Slack message (only replies in a thread), so nothing here.

Tests: `server/tests/integration/outbound-mail.test.ts` 「返事を待つ」 (pre-ticked / unticked
offer, a bad day refused with nothing sent, a failed send waits for nothing, unticked → nothing,
ticked → the 返事のお願い with the day and the task, their reply → checking, `unknown` → 送られていた
starts it), `server/tests/unit/inbox.test.ts` 「we sent first」 (placement, task link only when
readable, the task's assignee told only when a reader, automatic reply ignored, the clock never
before the morning, then follow_up), `server/tests/unit/mail-message.test.ts` (the default day,
the day's range, v5 / v4 additive), `client/tests/outbound-mail-tools.test.ts` (only a day leaves
main, a stored card keeps the offer), `client/tests/ui/mail-draft-card.spec.ts` (unticked old
draft sends nothing to wait for; pre-ticked, the day changed, the send carries it).

## Attachments (plan §14-1 「承認した送信を中身の版に固定」, owner decision 2026-11-06)

The first use is div's proposal: the company Skill `sales-proposal-v1` writes a PDF under
`<department>/.personal/提案書/<date>_<customer>/…pdf` on the member's PC (never synced), the AI
attaches it, the member opens it on the card and sends. Drive links are not used (their content
changes after the person looked).

- **What**: a **new mail** only (not a reply in a thread — Gmail's media upload cannot carry the
  `threadId` — not Slack: 400 `ATTACHMENT_NOT_HERE`); at most 3 PDFs, 10 MB together
  (`ATTACHMENT_LIMITS`, `attachmentListProblems`); each file's bytes start `%PDF-`
  (`looksLikePdf`); its name is `sanitizeAttachmentName`'d (last path segment only, NFC, no control
  or direction characters, ≤ 120, ends `.pdf`). Else 400 `ATTACHMENT_INVALID` (413 for a body over
  the limit, Hono `bodyLimit`). All in `shared/core/mail.ts`.
- **Fixed with the version**: the canonical content carries `attachments: [{ name, size, sha256 }]`
  in order — additive: a mail without files keeps `attachments: []`, its old canonical text and hash
  (`mail-message.test.ts` "additive"). Attaching (`POST …/attachments { expectedVersion, name,
  contentBase64 }`, JSON with base64: the existing body style, `serviceBody`, and the AI's
  `keyedWrite`) and taking off (`DELETE …/attachments/:sha256?expectedVersion=N`) each make a new
  version in the same transaction as any edit (fixed payload, record fields, version row and the
  bytes); a `PUT` keeps the files. The same bytes again change nothing. So a file swapped after the
  person looked is a new hash: the send answers `CONTENT_CHANGED`.
- **Storage**: `outbound_mail_attachments` (company handle `outbound`, `HANDLE_TABLES`; one row per
  distinct file of a draft by sha256: name, size, `application/pdf`, bytes, who / when,
  `bytes_deleted_at`); each version's list in `outbound_mail_versions.attachments_json` (nullable,
  `migrateOutboundAttachments`; null = none, every version from before).
- **Who**: the draft's author only — uploading and taking off with the session **or** the AI's act
  token (the AI attaches the Skill's output; it still cannot send); **downloading**
  (`GET …/attachments/:sha256`, `application/pdf`, `Content-Disposition: attachment`, `no-store`,
  `nosniff`) with the session only, and only a file of the current version: the person opens exactly
  what will be sent — the author, and once it went a member who reads that sent mail in full (`openable`, "Who reads
  a sent mail"). Anyone else / another company / a missing id: the same 404 `MAIL_NOT_FOUND`; a
  file the version does not name: 404 `ATTACHMENT_NOT_FOUND`; bytes deleted: 410 `ATTACHMENT_GONE` (with the
  sentence of the rule that took them, below).
- **Released apps** (the compatibility choice): the hash alone is not proof that the person saw
  the files — the server made it and any app echoes it. A send of a version with files must carry
  `attachmentsShown` = the sha256 of every file the card showed (exactly the version's set), else
  409 `ATTACHMENTS_NOT_SHOWN` with a sentence a released card shows as is
  (「…お使いのアプリでは表示できません。アプリを新しくして…何も送っていません。」). A version without files
  needs nothing new, so released apps send them as before.
- **Sending**: before the send row, each file is read from storage and its size, sha256 and `%PDF-`
  checked against the version (else 409 `ATTACHMENT_CHANGED`, nothing sent, no send row). The
  message is `multipart/mixed` (`lib/mail-message.ts`: the same text part; each PDF base64 with
  `Content-Disposition: attachment` and `name*` / `filename*` as RFC 2231 continuations of
  percent-encoded UTF-8 — only attr-chars and `%` in a value, so a name can never close the
  parameter or start a header; lines ≤ 78), sent by `MailSender.send(…, { upload: true })` →
  Gmail `POST /upload/gmail/v1/users/me/messages/send?uploadType=media` (`message/rfc822`), the one
  upload `gmailCallAllowed` lets through (`google-connector.md`). Without files: the plain `raw`
  send, byte for byte as before. Never retried.
- **Retention** (no size quota: per mail 3 PDFs / 10 MB, nothing per company — owner decision
  2026-12-14, audit 2026-12-05 中12; the daily send count is "Daily send limit" above): the bytes go with the body
  (`cleanupBodies`, 30 days after sent / discarded), and **a draft nobody changed for 90 days**
  (`MAIL_DRAFT_FILE_RETENTION_DAYS`, `services/outbound-mail.ts`: no version made since — attaching,
  taking off and editing each make one; never one with a send `sending`, `unknown` or `sent` — the person
  still decides, a send under way must leave a sent mail with its copy, and a send row `sent` before its
  mail was marked finished is a sent mail) loses its files' bytes too, the draft
  and its text staying. The name, size and sha256 stay in the versions; the view says `bytesDeleted` and
  `bytesDeletedText`, the sentence of the rule that took them (`fileGoneText`: deleted before the mail was
  finished → 「…下書きが90日変わらなかったため…もう一度付けてください。」, also after a later discard; else
  「…送ってから30日たったため…」 / 「…下書きを捨ててから30日たったため…」); the card and the AI's summary
  (`removed`) show it as is (an older server's answer without a reason: the neutral 「保存の期間を過ぎたため…」). The card offers no ［確かめて送る］ while a
  file of the draft has no copy (［外す］ stays); a send of such a draft → 409 `ATTACHMENT_GONE` with that
  sentence + 「何も送っていません。」 (not `ATTACHMENT_CHANGED`), nothing sent, no send row, and the card goes
  back to the draft and reads it again — also when 「開いて確かめる」 answers `ATTACHMENT_GONE` (the IPC keeps that
  code). Attaching the same bytes again keeps them again
  with a new version (same content hash; the 90 days start over); `mail_draft_update` sends a removed file
  up again (`tools.ts`: a file on the draft is skipped only while its copy is kept). Rows are per draft
  (company, message, sha256): the same file in another draft is that draft's own copy, judged by its own
  last change; another company's never. When a draft leaves
  「下書き」 (sent or discarded), the bytes of files its last version no longer names go at once
  (`dropUnsentFiles`): nothing will send them.
- **Logs**: never a file name or bytes (ids and fixed words only).
- **The app**: `mail_draft_create` / `mail_draft_update` take `attachments: [{ path }]` (≤ 3; paths
  in the company folder, `.personal/` allowed). Main reads each (`electron/records/mail-attachments.ts`
  `readMailAttachment`, bound in `features/chat/server-config.ts` to the consultation's company
  folder): it must resolve — realpath, links followed — inside that folder, end `.pdf`, start
  `%PDF-`, ≤ 10 MB; one that cannot be read stops the tool before anything reaches the server. Then
  the draft is made or changed and the files uploaded with the turn's record token
  (`access.call`, 120 s); for an update the list is the draft's list (files no longer named are
  taken off; `[]` takes all off). The tools and `recordsInstructions` say: PDFs only, the draft is
  not sent, the member checks them. The AI is told names and sizes, never a path.
  The card (`MailDraftCard`, so also `PreparedMailCard`) lists each file (name, size) with
  「開いて確かめる」 — IPC `outboundMail:openAttachment` (main downloads with the session, checks
  `%PDF-` and the sha256 asked for, saves it under `<temp>/acb-mail-files/<random>/` (older than a
  day removed), opens it with the OS viewer; the bytes never reach the renderer) — and, on a draft,
  「外す」 (`outboundMail:removeAttachment`, a new version). The confirm step lists them again
  (「付いているファイルも、このまま送ります」) and the send carries `attachmentsShown`
  (`outboundMail:send`'s 5th argument; main lets only sha256s leave). No ハッシュ on screen.

Tests: `server/tests/integration/outbound-mail.test.ts` 「attachments」 (the AI attaches, the same
bytes change nothing, an edit keeps them; only PDFs / 3 / 10 MB / the name / a stale version, nothing
written; only the author downloads, the AI cannot, the same 404 for a colleague and another company
on all three routes; a released app's send refused, a file swapped after confirming →
CONTENT_CHANGED; other bytes in storage → ATTACHMENT_CHANGED with no send row; the upload way, the
MIME parsed back with the Japanese names and exact bytes, mails without files still `raw`, the
allow-list's exact upload; taking a file off, its bytes gone at discard, the rest after 30 days,
410; 「a draft nobody changed for 90 days」: removed after 91 days, kept at 89, the same file in a draft
changed today, another company's draft of the same id, a mail discarded today and a send under way or
unknown or sent (not yet marked finished) kept, one that came back not sent removed, a second run changes nothing, the sentence on the view
/ the AI's view / the download / the send with nothing sent and no send row, still the idle reason after a
discard, attaching again keeps it; no file name in logs), `threads.test.ts` (a reply and a Slack reply take no file),
`server/tests/unit/mail-message.test.ts` 「attachments」 (canonical additive, names, the message
without files byte for byte, the MIME and RFC 2231, refusals), permission matrix + `CROSS`,
`company-scoped-sql.test.ts`; `client/tests/outbound-mail-attachments.test.ts` (path escape, links
out, non-PDF, size, nothing made on a bad file, record token not session, the update's list, the
send's `attachmentsShown`, opening only the bytes asked for, a removed file sent up again and named to the AI), `client/tests/ui/mail-draft-card.spec.ts`
(files shown, opened, one taken off, listed again at confirm, the send names those shown; a removed copy:
the reason shown, no open, no ［確かめて送る］; a stale card's refused send or open reads the draft again).

## Words by channel and state (consistency audit 2026-12-17 H01–H03)

What is said about an outgoing message — on the card, in the server's answers and to the member's AI — is read from one
table, `shared/core/outbound-words.ts` (`OUTBOUND_CHANNEL_WORDS` by channel, `bodyGoneText(channel, state)`,
`unknownText`, `mailToAiText`), never written per screen: a channel added later is one more row, and
`client/tests/outbound-words.test.ts` walks every channel × state (× whose it is) so none inherits a mail's words.

- **Result unknown**: mail → 「…Gmail の送信済みを確かめてください。」, Slack → 「…Slack のスレッドを確かめてください。」 — the
  server's answer, the card shown again later (no notice of its own) and the AI's summary alike. Sent: 「メールを送りました。」 /
  「Slack に返事を送りました。」.
- **Body gone** (retention, below): sent → 「本文は送ってから30日たったため…（Gmail の送信済み / Slack のスレッドには残っています）」;
  discarded → 「本文は、捨ててから30日たったため…」 (never 「送ってから」: a discarded draft may never have gone); a draft or
  `unknown` (retention never takes theirs) → the neutral 「保存の期間を過ぎたため…」.
- **Whose it is**: `OutboundMailView.byMe` (author = the member asking). A colleague's sent mail the member reads in full
  ("Who reads a sent mail") is told to the AI as another member's, with its From, never 「the member sent this」; absent or
  malformed → not theirs. The AI is told by the real state on **every** tool's answer (`mailToAiText(draft, 'shown' |
  'made')`), so a reused meeting mail or a file update that answers a message already sent is never 「NOT sent」. The card
  of a colleague's message says no 「あなたとして」 (Slack), an unknown result 「届いたか分かりません（送った人が確かめます）。」
  (`unknownText`) and offers no 送られていた／送られていなかった (only the sender answers). The confirm step's last line is
  the channel's (`confirm`: a Slack reply is not called a mail).

## Retention (§9 q9)

`cleanupBodies` at startup + every 24 h (`lib/mail-body-retention.ts`, one run per server, each
company through its handle): a mail `sent` or `discarded` more than 30 days ago loses its body — the mail service's
own finish (`finished_at`: sent, the person's 「捨てる」) or, for a draft that ended any other way (the inbox putting a
reply draft away — 「もう返した」, her reply seen, the flow moved on — or any later writer), its record's move into the
ending state it is in now (`ENDED_STATES` = the type's final states; `endedAtOf`: the ledger's newest entry into it, so a
later write that changes no state does not start the clock again) more than 30 days ago (a draft brought back is a draft
again and kept; drafts ended before this rule are reached the same way, no clean-up step; the card's ［戻す］ is offered
only while the body is kept, `contact-threads.ts`) —
the fixed payloads' canonical text (`clearBodies`) and its attachments' bytes; the hash, recipients,
subject, Gmail id, state, ledger and the files' names, sizes and sha256 stay. The view says
`bodyDeleted` (and each file `bytesDeleted`, its words by the same ending time). Test:
`server/tests/unit/discarded-draft-retention.test.ts` (every transition into an ending of
`SERVICE_TRANSITIONS.outbound_message` and the inbox's three ways, made without the finish; the clock; an ended draft's
files kept until then; the card — each mutation-checked). In the same run, a draft not finished whose newest
version is older than 90 days loses its files' bytes only ("Attachments"; `idleDraftsWithFiles`) — never one whose record
ended while its body is kept (its files go with its body; one whose body went another way, an operator's erasure, is idle
again). The ended-draft pass reads the ledger only for a record already in an ending state, and asks again inside the
deletion's transaction (a draft brought back meanwhile is kept). A file's words say the 90-day rule when it went before the
ended mail's 30 days were over.
Both passes pick only what still has something to delete, so a second run changes nothing; the run is
synchronous (no request interleaves between finding and deleting). Logged as counts only.

## Routes (contract `shared/types/outbound-mail.ts`)

```
/api/companies/:companyId (session)        /api/records-ai (record token)
POST /outbound-recipients                  POST /outbound-recipients   (read; mail_recipients)
POST /outbound                             POST /outbound              (act; mail_draft_create)
GET|PUT /outbound/:messageId               GET /outbound/:messageId (read; mail_draft_show), PUT (act; mail_draft_update)
GET|POST /outbound/:messageId/recipients   —
POST /outbound/:messageId/attachments      POST /outbound/:messageId/attachments (act; tools' `attachments`)
DELETE /outbound/:messageId/attachments/:sha256   DELETE (act)
GET /outbound/:messageId/attachments/:sha256      —   (no route: the person opens what will be sent)
POST /outbound/:messageId/send             —   (no route: the AI cannot send; { hash, awaitReply?, attachmentsShown?, resendReason? })

POST /outbound/:messageId/resolve          —
POST /outbound/:messageId/discard          —
GET|PUT /mail-visibility (owner/admin)     —   (「送ったメールを見られる人」, above)
```

`/outbound-recipients`, not `/outbound/recipients`: a static segment next to `:messageId` makes
Hono change routers (`records.md`). Permission matrix rows + `CROSS` for every `:messageId` route.

## The app

- Tools on `acb_records` (where the type `outbound_message` exists): `mail_recipients` and
  `mail_draft_show` (read, Codex too) and, with an act token, `mail_draft_create` /
  `mail_draft_update`; there is no send tool. The AI is told the draft is NOT sent
  (`aiMailSummary`, `recordsInstructions`).
- `mail_draft_show { id }` changes nothing: it reads the member's own draft, or a sent mail they read in full
  (`openable`, "Who reads a sent mail"; the same 404 for anything else) and adds a **new** card with its current version and state at this point of the
  consultation — a sent / discarded mail shows in that state, without 「確かめて送る」. Earlier cards
  stay as they were. The tool descriptions and `recordsInstructions` tell the AI to use it to
  point the member at an earlier draft and never to edit content just to get a new card (seen in
  verification: the AI changed a subject only to re-show a draft far up a long consultation);
  `mail_draft_update` is for changes the member asked for.
- A draft becomes the data part `data-mail-draft` (`MailDraftCard`, stored with the message as
  `mailDrafts`), drawn by `src/features/chat/components/MailDraftCard.tsx`: From, To / CC with
  each source's label, subject, the **whole** body, 「本文にリンクが N つあります」,
  「この宛先に送るのは初めてです」, 直す (a new version), 「確かめて送る」 → a confirm step showing
  everything again with 「中身が変わっていないことを確かめて送ります」 → send with the hash shown;
  states sent / unknown (送られていた／送られていなかった) / discarded. No ハッシュ / OAuth on screen.
- The same card shows a task's draft in the task card's 「AI が用意したもの」
  (`PreparedMailCard.tsx`: `outboundMail:get` reads the latest version, so a draft is checked and
  sent from the task without going back to the consultation; `tasks-ui.md` "The card").
- IPC (main, the session stays there): `outboundMail:get`, `:recipients`, `:update`,
  `:addRecipient`, `:send`, `:resolve`, `:discard`, `:openAttachment`, `:removeAttachment`
  (`client/electron/features/outbound-mail/ipc.ts`; ids and hashes checked before anything leaves).

## Logs

Never a subject, body, address or attachment name / bytes: ids and fixed words only (`logError`). Test: the integration
test greps every log line.

## Tests (each guard mutation-checked)

`server/tests/integration/outbound-mail.test.ts` against the fake Google and fake HubSpot: an AI
token reaches no send / resolve / discard / typed path and the session routes refuse it; an
address not from a source (or as a ref) refused; old / malformed hash → nothing sent; no consent
→ `needsGoogleConsent`; header injection through subject or a typed address refused; another
company's / member's draft → the same 404, nothing changed; an attendee removed from the calendar
→ not sent; HubSpot unreadable → not sent; the send (From, To, Cc, subject, body as written; the
interaction with domains only); a lost answer → `unknown`, exactly one mail, no resend, resolve;
no token in any answer, log or table, no content in logs; retention with a fake clock.
`server/tests/unit/mail-message.test.ts` (encoding, no header injection).
`client/tests/outbound-mail-tools.test.ts` (tools, refs only, token not session, the card stored,
showing a draft again = a GET only and a new card,
the send with the session and the shown hash). `client/tests/ui/mail-draft-card.spec.ts` (sources
shown, confirm step, the shown hash sent). Permission matrix + `CROSS`, `company-scoped-sql.test.ts`.
