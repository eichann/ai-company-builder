---
paths:
  - "shared/core/decide-list.ts"
  - "shared/types/decide-list.ts"
  - "server/src/services/decide-list.ts"
  - "server/src/routes/decide.ts"
  - "server/tests/unit/decide-list*.test.ts"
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

## Still to settle in slice 3 (「見た。あとでやる」; Codex review 2)

- #3: the table's cleanup and its cap must not reveal changes to a record the member no longer reads (a mark of an
  unreadable record is kept and counted whatever its state; freeing room is a separate, explicit reset).
- #6: undo vs. a re-press from another PC: state "the last operation to arrive wins" and test it, or add an
  operation revision; drop the unconditional "the same press twice is always `already`".
