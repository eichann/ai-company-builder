---
paths:
  - "shared/core/decide-list.ts"
  - "shared/types/decide-list.ts"
  - "server/src/services/decide-list.ts"
  - "server/src/routes/decide.ts"
  - "server/tests/unit/decide-list*.test.ts"
  - "client/src/features/decide/**"
  - "client/electron/features/inbox/decide-*.ts"
---

# 「決めること」 of the new inbox (新しい受け箱 A と B)

Design 「新しい受け箱 A と B の設計（案）第2版」 (2026-12-02, every recommendation of §6 approved by the owner) and
Codex's second review of it. Phase 1 is being built in slices: 1 the rule and the answer's types (this file's
`shared/` parts), 2 the server's read, 3 「見た。あとでやる」, 4 the app's main process, 5 the screens (behind the new
inbox's switch). Until slice 5 nobody sees it.

## What it is

What the member must decide now, **chosen afresh from the records on every read**: no new record type, state,
field or notice. The one rule is `shared/core/decide-list.ts` (`decisionKindOf`, `comeBackOf`, pure); the server
hands it only records it has already checked the member reads.

Phase 1's kinds, first match wins (`DECIDE_KINDS`, closed, additive — the app reads the names):

| order | kind | when (`holder` = `turnHolder`, checked against the member or the absent member they cover) |
|---|---|---|
| 1 | `approval` ④ | `approval` `pending`, or `sent_back` (`detail: sent_back`) |
| 2 | `unsorted` ② | `interaction` `unsure`; or `unclaimed` of a department the member reads (`detail: department`, the server's check) |
| 3 | `reply_needed` ① | `reply_request` not `waiting_reply` (the AI's turns have no holder) |
| 4 | `asked` ③ | `ACCEPTANCE` state; or a `task` in `review` (`detail: review`) — also when its requester reviews, so never ⑦ |
| 5 | `minutes_proposals` ⑤ | a `minutes_review` task with at least one open proposal the member reads (the server's link rule) |
| 6 | `came_back` ⑦ | `comeBackOf` below |

Never: a task or reply request waiting for their reply (「待っている」: the reply shows as ① on the contact's side, or
as a notice when the AI settled it), a final state, a proposal, the AI's turn without a stopped run, a plain to-do.

## 頼まれごと (`?include=handed`, record switches 2026-12-11)

For a member whose やること list is off (`tasks.md` "Each member's record switches"), so nothing asked of them is missed.
`GET /me/decide?include=handed` adds a 7th, last rule: any other `task` in the member's turn they did not make is
`asked` with `detail: handed` (and its `due`). **Without it no other `task` is added** (another type's work that first came to the member is listed either way: below). The
answer then carries `handed: { total }` — also how the app knows the server understood (an older one ignores the query):
it must not hide the やること list without it.

- **Who made it** is the ledger's (`madeBySelf` in `shared/core/record-origin.ts` — the notices of 「使う記録」 ask it too — over the newest `create` / `adopt` entry, `newestEntries`), never
  `requested_by`, which any creator may fill in with anyone's name. Theirs: in person or their AI in a conversation. Not
  theirs: another member, the server (定期の仕事, 「議事録を確認する」), an AI **run**. Covering someone: made by either of the two.
- Still never: a task waiting for a reply (it comes back when the wait is over). The company's `taskList` is not asked.
- Over `DECIDE_MAX`, 頼まれごと are cut first (the other decisions are never pushed out); `total`, `items_cap` and
  `handed.total` say there are more.

## Another type's work that first came to the member (design 型の型の入れ替え §9-4, 「狭く足す」, 2026-12-14)

The kinds and their order above stay. An 8th, last rule (`workArrivalOf`, called only by `decisionKindOf`): a record of a
type that is **not** a core type, implementing `work`, in the member's turn, is `asked` / `detail: handed` (「頼まれています」,
its time the arrival's) when:

- **it came to them** — the newest entry that made the turn theirs (the same ledger walk as ⑦, within the newest
  `TURN_ENTRIES_MAX` rows; older is not shown) came from **nobody's** turn (a create, a proposal taken up, an empty
  assignee filled, a final state reopened). From another person it is ⑦ `from_person`; the AI's hand-over ⑦ `draft_ready`;
- **a person asked** — the entry is a person's, or an AI's at a person's request (`askedBy`). An outside system's
  import / sync (`external`) and an AI on its own (a job, a run) asked nobody: not shown (owner decision to confirm);
- **not self-assigned** and **not dealt with** — not written by the member, their AI at their request, someone on their
  behalf (or, covering someone, by that member), and no write of theirs since (as ⑦: a tag counts; no 「見た」 yet);
- **not waiting** — `waiting_on` empty and the state not `waiting` (やること's 返事待ち for any type); final, the AI's
  turn and a proposal are nobody's turn.

Visibility, gone records, the delegate (`actingFor`), a stop's owner and the cap are the list's own (above): the rule
sees only what the read check let through. Its rows are 頼まれごと: cut first at `DECIDE_MAX`.

**Listed to every app** (owner decision 2026-12-14, 「版の差のための仕組みを軽くする」: an app older than these rows is refused by
the server's minimum app version, so nothing is split by app). `?include=handed` keeps its own meaning (the member's other
tasks, 頼まれごと). `ACCEPTANCE` and `WAIT_OVER` stay core-only. Tests: `decide-list-core.test.ts`, `decide-list.test.ts`,
`record-switches.test.ts` (every app gets it, not the one who asked), `decide-list-one-way.test.ts` (the server writes no
kind of its own and imports no part of the rule past `decisionKindOf`), `client/tests/interface-names.test.ts` — mutation-checked.

## ⑦ came back (`comeBackOf`), the same record only

- `draft_ready`: the newest entry that made the turn theirs came from nobody's turn, out of an AI-turn state, written
  by the AI. `from_person`: it came from another person's turn, not written by them. Found by walking the record's
  newest `TURN_ENTRIES_MAX` (50) ledger rows back from the current values (each row's `state` / `assignee` /
  `next_actor` `before`); a return older than those rows is not shown. Key `v:<that entry's version>`.
- Gone once the viewer — or the absent member they cover — writes **any** entry after it (in person, their AI
  `askedBy` them, anyone `onBehalfOf` them), or the turn leaves them. Version order of the one record: no clock.
- `stopped`: the record (a type implementing `request`) is in an AI-turn state and one of **the viewer's** open runs
  on it waits for a person (`AI_RUN_PERSON_STATES`). A record may have several open runs (one per step): the latest
  changed one, then the smallest id, is shown (stable). Key `run:<run id>:<generation>`; the generation rises when
  the run is claimed again, so stopped again after 「もう一度」 is a new key. Pressing anything on the record leaves it;
  the run leaving the waiting state or the record leaving the AI's turn clears it. A meeting's stop stays the old
  inbox's meeting row.

## The delegate (Codex review 2 #5)

`DecideFacts.me` is always the signed-in viewer (visibility, writes that deal with a return, and later the 「見た」
table are theirs); `actingFor` is the absent member they cover today, when a record is looked at as that member's
(the turn is checked against `actingFor`; a write by either deals with a return). The item carries `actingFor`.
When the absence ends the server stops passing it and the item goes.

## The answer (`shared/types/decide-list.ts`)

`GET /api/companies/:id/me/decide` → `DecideListAnswer` (`available`, `items` ≤ `DECIDE_MAX` 200, `total`,
`coverage` (`items_cap` when total > 200), `checkedAt`). `DecideItemView` has no folder, path, department name,
address or body. Its `key` is always `record:<id>`, one row per record (Codex review 2 #9: no aggregation into a
contact row in phase 1); ① carries `contactId` only when the contact is not removed, the link is allowed
(`linkAllowed`) and the member reads it — else the contact's id is never in the answer. `returnKey` is there for
slice 3's 「見た」.

## The server's read (`services/decide-list.ts`, `routes/decide.ts`; slice 2)

`GET /me/decide`: `companyMember`, session only, `Cache-Control: no-store`; **writes nothing** (test 「GET changes no
table at all」). Records off → `available: false` and nothing else (200: the app empties the list; a route that is
not there — an older server — is the 404 the app falls back on). Wired only in `composition.ts` and `app.ts`
(`decide-list-one-way.test.ts`).

- **Visibility first, counting after** (Codex review 1 #1, review 2 #1, #2): every candidate is read **page by page
  by id, with no cap** (`RecordRepository.candidatePage`, `AiRunRepository.openRecordRunsPage`) and passes the member's
  `recordReader`, the type's 「使う機能」 and the old-connection check before anything else about it is read. The
  existing capped readers (`waitingFor`'s 20,000, `inbox.department`'s 500, `aiRuns.openOf`'s 500) are **not used**.
  Candidates: request types in a turn state with `next_actor` = the member or whom they cover (or none and
  `assignee` = them); unclaimed `interaction`s; the records of the member's own open runs on records waiting for a
  person. `notOwnerOnlyOfOthers` drops in SQL only what the reader would refuse anyway (someone else's owner-only).
- **The contract** (Codex review 2 #4, chosen: exact): `total` is the exact number of items — readable records that
  classify as a kind; the order is applied to all of them and only then cut to `DECIDE_MAX`. The work grows with the
  member's own open turns (plus pages of records they cannot read), never with what others have.
- ⑤: the review task's meeting (live, `linkAllowed`, read), then the meeting's incoming `meeting` links (ids only),
  their sources a page at a time — `proposed` tasks, `linkAllowed` to the meeting, read — until the **first** one
  that counts; none found is none, however many links (Codex review 2 #2).
- ⑦: ledger rows only for records in the member's (or a covered member's) turn, `FIRST_ROWS` (5) first, the newest
  `TURN_ENTRIES_MAX` (50) only where `needsOlderRows` says older rows could change the answer (a seeded test checks
  the first rows decide exactly as all rows whenever it says no). One indexed read per record, no note or content
  (`turnEntries`); `stateFields` reads short fields only. A stop is the viewer's own run, never a covered member's.
- Titles and `contactId` are read only for the items answered (they change no item, total or order).
- **Measured** (2026-12-02, this Mac, `vitest`, median of 15): 200 items each needing 50 ledger rows — 24–29 ms
  (the design's 50 ms budget); + 1000 open to-dos of hers that are no decision — 51–57 ms; + 5000 unreadable turns,
  2000 unreadable department mails, 1000 stopped runs on unreadable / missing records — 57–63 ms; + 20 review tasks
  whose meetings have 100 unreadable proposals each — 67–74 ms. Over the budget only beyond the budget's own case;
  the next lever is fewer statements per record (`turnEntries` is one per record).

## What the AI dealt with by itself (「AI が済ませたもの」, owner request 2026-12-02)

The owner doubted ACB read all his mail: it does, but much is closed without him (newsletters, automatic mail, the AI's
「やることにしない」 / 「返事は要らない」) and the app showed none of it. Read-only, chosen afresh like 決めること: no new record
type, state, field or column.

- **What counts** (`aiDoneOf`, `shared/core/decide-list.ts`, pure): the member's own `interaction`s (`assignee` = the
  member; no delegate) whose entry into their final state, within `AI_DONE_DAYS` (7, the span of 「過去7日を見直す」), was
  intake's (`excluded` made directly — no `from` — by the actor `INBOX_ACTOR` itself, id and kind: `bulk` / `automated`
  by `intake_reason`), the inbox's own later `judge` into `excluded` (`source_gone`: the message's original is gone,
  inbox.md "When the original is gone"), the AI's `set_aside` (`excluded` by an `ai` actor) or the AI's `judge` into `handled` with nothing
  made from it (no live `task` / `reply_request` linking it by `interaction` that the member reads, through an allowed
  link — `linkAllowed`, as 決めること's contacts) and **a thread with any reply of ours is left out** (an `out` row in
  `inbox_messages`; read lazily, only for a message the AI's judgement closed). The entry's `askedBy` being the member
  (their own AI at their request) is not 「without asking them」: left out. Never the member's own `drop`, a reply request
  or task made from it, the mailbox's `left_inbox`, a reply check.
- **The read** (`decideList.aiDone`, `GET /me/decide/ai-done`, session, `no-store`, writes nothing): candidates through
  `candidatePage` with `changedSince` (the state row's time ≥ the window's start: a close inside the window changed it
  then; every page), each through the same `reads` as 決めること (reader, 「使う機能」, old connection) before its ledger
  (`turnEntries`, `AI_DONE_ENTRIES` 20 rows, no note), links, messages or fields are read; the cap (`AI_DONE_MAX` 100)
  and the order (newest first) last, `total` exact. Records or the inbox off → `available: false`. The item: title,
  `why`, `at`, `version`, and `putBack`: `take_up` in `excluded` — the type's own 「やることにする」 (`who: [assignee]`, back
  to 届いた: the AI judges it again and may not set it aside again, inbox.md `PERSON_DECIDED`) —, `needs_reply` for
  `no_reply` — 「返事が要る」 (owner decision 2026-12-03, `inbox.md` "返事が要る": a 返事のお願い for the message through
  `POST …/inbox/items/:id/needs-reply`, checked by the same core rule `aiClosedAsNoReply`, `interaction-closure.ts`, and the
  same judgement of work made from it, `services/message-work.ts` `seenWorkFrom` — so the button the list offers works; the
  message is not moved). An app that does not know a value drops it (no button). **Measured** (2026-12-02, this Mac, `vitest`, median of 15; 80 % bulk, 20 % no-reply):
  300 closed in the window — 8.5 ms (+ 10,000 closed before it: 18.8 ms); 2,000 in the window — 43 ms (+ 10,000 before:
  41 ms). The ledger's `finishedSince` filter took 5–6 s for 2,000 + 10,000 (an EXISTS per row and page), hence
  `changedSince`. Next levers if needed: one statement for every record's ledger rows, or the count only until opened.
  Tests: `decide-list.test.ts` 「AI が済ませたもの」 (unreadable messages and work change nothing, also around the cap;
  owner-only; her own drop; the window; only `INBOX_ACTOR` as intake; her own AI at her request; work only through an
  allowed link; GET writes nothing — mutation-checked),
  `inbox.test.ts` 「AI が済ませたもの」 over the real intake / judgement / engine (each reason, what is not listed, take_up at
  the listed version then `PERSON_DECIDED`).
- **The app** (behind the new 受け箱's switch): main reads it with the session through the shared reads
  (`DecideReads.aiDone`), IPC `inbox:decideAiDone` — only for the company whose 決めること has an answer (the switch on), else
  `none`, and an older server's 404 is `none` (the entry hidden). The renderer reads it again each time main read
  決めること (`inbox:decideChanged`; no clock), and draws 「AI が済ませたもの n件」 at the bottom of 決めること
  (`AiDoneList`, closed at first; demo 第3.1版 F7): a row opens the contact's card (`card.open`), 「やることに戻す」 sends
  `tasks:act` with the listed action and version — its line says what happens next from the member's 「自動で進める」 read
  after the press (`aiTurns:settings`; on → 「やることに戻しました。AI の番です。」 (the state, never a promise: the agent may not act on records), off or unreadable → 「…AI が見るのは
  「自動で進める」がオンのときです。」, `takeUpWords`; never 決めること, where 届いた is not: audit 12-17 H08) with ［連絡を開く］ —, 「返事が要る」 the IPC `inbox:needsReply` with the listed version — its line
  「返事のお願いにしました。AI が下書きを用意します」 (自動で進める off: 「…決めることから返事を書けます」) with ［連絡を開く］ and
  ［取り消す］ = the 返事のお願い's `drop` with the note 「返事が要るを取り消しました」 at the version the press answered (then
  「返事のお願いを取り消しました」; the row does not come back: work was made from it) — `ALREADY_MADE` says 「もう返事のお願いに
  なっています」 with no ［取り消す］ (`putBackAiDone`, `undoNeedsReply`; 決めること is read again on main's own moments — never `watchDecide` from the press, which would watch a company again after a switch, Codex). Tests: `client/tests/decide-inbox.test.ts`,
  `decide-watch.test.ts` (the IPC gate, mutation-checked), `src/features/decide/api.test.ts`, `tests/ui/decide-inbox.spec.ts`.
- **The member's outside works under 決めること** (usability memo 67, 2026-12-04): above 「AI が済ませたもの」, AppShell hands
  in (`useDecideSlot` `belowList`) the 「外から届いた仕事」 section of Settings → 定期の仕事 (`OutsideWorks`, lazy,
  `inMotionOnly`): only works still moving or waiting for a person (`open`, `needs_person`, `stopped`; a draft of the last
  day — `features/jobs/model.ts` `outsideWorksInMotion`), with 「片付ける」 as there. Not counted in 決めること's number (the
  server's list is records only); a failed read shows nothing. Read when drawn. Tests: `src/features/jobs/model.test.ts`,
  `tests/ui/decide-inbox.spec.ts` "memo 67" (mutation-checked).

## Still to settle in slice 3 (「見た。あとでやる」; Codex review 2)

- #3: the table's cleanup and its cap must not reveal changes to a record the member no longer reads (a mark of an
  unreadable record is kept and counted whatever its state; freeing room is a separate, explicit reset).
- #6: undo vs. a re-press from another PC: state "the last operation to arrive wins" and test it, or add an
  operation revision; drop the unconditional "the same press twice is always `already`".
