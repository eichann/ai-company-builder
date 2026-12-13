---
paths:
  - "shared/core/approvals.ts"
  - "shared/core/fixed-content.ts"
  - "shared/types/approvals.ts"
  - "server/src/services/approvals.ts"
  - "server/src/services/approval-access.ts"
  - "server/src/services/fixed-payloads.ts"
  - "server/src/routes/approvals.ts"
  - "server/src/ports/fixed-payloads.ts"
  - "server/src/adapters/sqlite/fixed-payloads.ts"
  - "server/src/lib/content-hash.ts"
  - "server/tests/integration/approvals.test.ts"
  - "client/shared/approvals.ts"
  - "client/electron/features/approvals/**"
  - "client/src/features/chat/components/ApprovalCard.tsx"
  - "client/src/features/chat/components/ApprovalCardParts.tsx"
  - "client/src/features/chat/approvalCard.ts"
  - "client/src/features/chat/approvalStore.ts"
  - "client/src/features/chat/hooks/useApproval.ts"
  - "client/tests/approval-tools.test.ts"
  - "client/tests/approval-card-ui.tsx"
  - "client/tests/ui/approval-card.spec.ts"
  - "server/src/services/source-slots.ts"
---

# Approval requests with fixed content (承認のお願い, milestone 4 G6)

Not to be confused with a scheduled job's 承認 (`jobs.md`): there an owner/admin's approval never consents for the
responsible person, also when they are the same person — their 「受け取る」 is a press of its own (owner decision
2026-11-18, `jobs.md` "Approving is not accepting").

Owner design 「節目4 議事録・お礼メール・承認」 §1-7, §3-2, §3-4, §4-3, §4-5, §9 q1 / q3, §11. A
plugin operation whose policy is `prior` is not refused: a person approves what the AI (or the
member) asked, and the core runs it. Approving is a person's act through their session only.

## Fixed content (`fixed_payloads`; reused by outbound mail, G8)

- Table `fixed_payloads` (company handle `fixedPayloads`, `ports/fixed-payloads.ts`,
  `HANDLE_TABLES`): `(company_id, owner_kind 'approval' | 'outbound_message', owner_id, version,
  canonical, hash, created_at, body_deleted_at)`, one row per version. **Never rewritten**
  (trigger `fixed_payloads_immutable`, `db/schema/fixed-payloads.ts` `migrateFixedPayloads`): no UPDATE of owner,
  version, hash or time; the text may only be cleared once, together with `body_deleted_at`
  (retention, design §9 q9).
- One hashing helper: `server/src/lib/content-hash.ts` `hashCanonical(text) → 'sha256:<hex>'`
  over the canonical text (`shared/core/fixed-content.ts` `canonicalJson` /
  `approvalPayloadCanonical`; mail brings its own canonical form). The app never hashes — **except a Skill asked to
  be shared**, whose approver's app computes the approval hash again from the downloaded bytes and the place before
  placing (below).
- `services/fixed-payloads.ts` (`createFixedPayloads`): `fix(companyId, kind, ownerId,
  canonical) → { version, hash } | null` (the next version; run it in the same transaction as the
  owner record), `current`, `currentOf`, `matches(companyId, kind, ownerId, shownHash)` (the hash
  the person was shown must be the newest version's and its text still kept: `changed` /
  `body-deleted` / `bad-hash` / `none`), `clearBodies` (retention).
- A difference of one space is a different content (§4-3, 「最初は甘くしない」).

## Making a request (`services/approvals.ts`)

- The operation routes (person: `routes/plugins.ts`; AI: `routes/records-ai.ts`) call
  `approvals.runOrRequest` / `createOrRequest`: the direct run first; on its `APPROVAL_REQUIRED`
  the request is made → **202** `{ outcome: 'approval-requested', approval: ApprovalView,
  existing }` (contract `shared/types/approvals.ts`). Nothing is sent.
- `prepareApproval` (plugins.md "The approval seam") runs every check and reads HubSpot's raw
  values now; the payload's canonical text is stored as version 1 and the `approval` record created
  by the service writer in **one transaction** (core types ensured first). Fields: requested_by =
  the member, assignee = next_actor = the approver, `approver_rule` (+ `approver_role` for a
  business role, approval version 5: `plugin-roles.md`), `operation`
  (`<plugin>.<operation>`), `payload_hash`, `payload_version`, `reason` = the AI's (or person's)
  note as the proposed reason; links `bundle` = the record **when its type implements `bundle`**
  (a 案件, a 企画; the core never names a business type — the record itself is always in the fixed
  payload, `payload.record`), `meeting` = the basis (`basis.meetingId`: must be a meeting record the
  requester may read, else 400 `BAD_LINK`); folder = the record's. The ledger actor is
  the person or the AI (the credential decides). Title: what changes (「金額の変更」), never a name.
- **The approver is resolved by the server**: `self` → the requester; `dept_manager` → the
  managers of the department holding the folder, the first by id who can read it (any of them may
  approve), else an owner / admin; `admin` → the first owner / admin by id who can read it. Nobody
  → 409 `NO_APPROVER`; the writer refusing a person who cannot read → 400 `APPROVER_CANNOT_READ`
  (never names the place).
- An identical pending request (same payload hash, same requester) is the answer (`existing:
  true`); nothing new is made.
- **One pending create per source** (owner decision 2026-11-06, design 「出どころの枠」 §9 rule 5 /
  §10 order 2): a create of a record (`create_deal`: `payload.create`, no record) has a source —
  its basis meeting, through the one order of `shared/core/source-slots.ts` (`createSourceOf`); an
  update or a create without a basis has none. A **pending** request of the same operation
  (`fields.operation`) and the same source key, made by anyone, **that the requester may read** —
  its place and the source record, through `recordReader` (`slots.heldBy`) — is the answer:
  `existing: true`, `alreadyRequestedBy` (member id) and `note` 「すでに〇〇さんがお願いを出しています。
  …まとめました。」 (`alreadyRequestedText`; the AI's tool passes it on). A request the requester cannot
  read is never met nor mentioned: they get their own. Approvals do not yet take a members-only or
  private place from their source (records.md "Not yet"), which is why the match is strictly
  reader-filtered.
- **No race**: both checks (identical, same source) run inside the transaction that fixes the
  content and creates the record (`transactions.run`, synchronous; before, an `await` sat between
  the identical check and the insert), so two requests at the same moment make one.
- **A move of the stage to or from a closing stage** (owner decision 2026-11-06, `plugins.md` "Field
  policies") is a request even where the stage is `auto` — over the person's route, the AI's token,
  and inside a step's run (with the step's `approvals`; else `NOT_IN_STEP`) — approver at least
  `dept_manager`. Other stage moves are written at once and are not requests (`APPROVAL_NOT_NEEDED`).
- The AI emergency stop stops the AI's requests (`prepareApproval`, and the token as a whole);
  people's requests and approvals go on.

## Reading

```
GET  /api/companies/:id/approvals?scope=mine|to-me&state=pending|any   session
GET  /api/companies/:id/approvals/:approvalId                          session
GET  /api/records-ai/approvals, /api/records-ai/approvals/:approvalId  record token (read only)
```

- Who reads a request: its requester, the person asked, whoever qualifies to approve it, owners /
  admins — and only while they may read its folder (`recordReader`). **For reading only** (the
  card `GET …/:approvalId`, the AI's read; `load(…, reading)`), also anyone who reads its folder
  **and** the source of a create of a record (its basis meeting) — exactly the people a merged
  request is told of, so the card of the request they were merged into opens; acting on it (approve,
  send back, withdraw, 「同じ」) and the list stay as before. Anyone else, and another
  company's id, gets the same 404 `APPROVAL_NOT_FOUND` as a request that does not exist. **The one copy of this rule** is
  `services/approval-access.ts` (`involves`, `standing`); every other road to a record asks it too through
  `recordReader`'s `ConcernedReading` (`records.md` "Records read by the people they concern"; review 2026-12-13 #1).
- The view: operation label, the record's title, each field before → after (**only while the viewer reads the record
  now**: a request about a record that became unreadable after it was made shows `changes: []` — nor are they in the
  list line's summary —, review #8; **approving it is refused** 403 `TARGET_UNREADABLE` 「対象の記録を読めないので、
  承認できません。依頼した人に確かめてください」 — what the approver cannot see they cannot approve; sending it back
  stays open) (the type's labels and
  `option_labels`, numbers with their % change), the basis (minutes quote; the minutes' title only
  when the viewer may read it), **precedents**, **materials**, the proposed reason, approver and
  rule, `hash` + `version`, `viewerMayApprove`, `viewerIsRequester`, the outcome (who, when, the
  note, the operation id). A create of a record, while pending, also shows `similar`
  (`similarRecords`, plugins.md "Similar records": up to 5 readable records — title, status, assignee,
  last update, why — the type's label and whether the outside system was asked) and
  `similarRequests`: other **pending** creates of the same operation the viewer may read (the
  reading rule above), from the same source (`sameSource: true`) or sharing a word of the title
  (`titleWords`), oldest first, at most `SIMILAR_MAX` — title, requester, date. The card lists them
  under 「似ているお願い（まだ承認待ちのもの）」.
- **Precedents** (design N8, §3-8): earlier approved / sent-back requests of the same company and
  operation sharing a field, whose folder is in the same department; each must be readable by the
  viewer **by the rule above** (its people, not only its folder: review #2), and so must the record it was about (its fixed payload's `record`, whatever its type) —
  **the count too** (an unreadable one is neither shown
  nor counted). Newest 5: date, before → after, outcome, reason, and the record's value now.
- **Materials**: the record at the version the request was made on, the meeting (kind `meeting`) — re-checked for
  the viewer every time; an unreadable one is left out (as if it did not exist). Files at a commit
  are not attached yet.
- No list screen (milestone 5): the chat's 「承認待ちを見せて」 uses the AI tools below.

## Approving, sending back, withdrawing (session only)

```
POST /api/companies/:id/approvals/:approvalId/approve     { hash, reason }
POST /api/companies/:id/approvals/:approvalId/send-back   { reason }
POST /api/companies/:id/approvals/:approvalId/withdraw
POST /api/companies/:id/approvals/:approvalId/same-as     { recordId, linkMeeting? }
```

- **The approver asked again before the send** (round 3): `approve` hands `executeApproved` an `approverNow` (role,
  the approval still pending and theirs to approve, the record still read) asked inside every precheck and after each
  outside await; gone → nothing sent, 403 `NOT_APPROVER`, the request stays pending (also when the precheck stopped it
  inside the send: that operation is recorded failed, the approval is not). The outside answer is written into the
  record only after the whole precheck is asked again. Tests 「the approver removed while the outside record is read…」,
  「…right before the write leaves…」. A failed create on no record carries its operation only to an approver still a
  member.
- **No other credential reaches them**: no record-token route (the AI lists and reads only), no
  admin-API or rule route. Tests: `approvals.test.ts` (an AI token on both route sets), the
  permission matrix rows.
- **「これと同じ…です（作らない）」** (`same-as`, owner decision 2026-11-02, plugins.md "Similar
  records"): only a create of a record (else 400 `NOT_A_CREATE`); readable (else 404) → the
  requester (pending or sent back) or whoever qualifies to approve (pending; else 403
  `NOT_APPROVER`) → still open (409 `NOT_PENDING`) → `recordId` a live record of the create's type
  the person may read (else 400 `BAD_LINK`, also for one that does not exist). The request becomes
  `withdrawn` (action `same_as_existing`, note `SAME_AS_NOTE` — never the record's name), the record
  kept as its `bundle` link when it is a まとまり; nothing is sent. `linkMeeting: true` also makes the
  request's meeting belong to it through `minutes.linkBundle` (the meeting's assignee or an admin;
  answer `meeting: linked | not-linked | not-asked`). Serialised with approving like the others.
  The card (`ApprovalCard.tsx`) shows 「これと同じ<型の名前>です（作らない）」 on each similar record
  and 「別の<型の名前>として作る」; the approve button stays disabled until one is chosen.
- Approve, in order: readable (else 404) → **qualifies** (`mayApprove` with requester / manager of
  the department holding the request's folder / owner-admin, from the server's data — or, as the
  delegate of an absent member they cover today (`actsFor`, `records.md` "Absence and the
  delegate"), that member's request (`self`), department (`dept_manager`), a role they hold
  (`role`, plan C3) or a request asked of them, never their admin role; a `role` request is met by
  its holders and owners / admins only, not by a department manager as such; 403 `NOT_APPROVER`) → `approvalReasonProblem` (400 `REASON_REQUIRED`) → pending (409 `NOT_PENDING`)
  → the hash is the newest version's (409 `CONTENT_CHANGED` 「内容が変わりました。もう一度確かめて
  ください」) → `executeApproved` (plugins.md). **Used once**: approve / send back / withdraw of one
  request are serialised in this server and every state change is a compare-and-set
  (`expectedVersion`) through the service writer.
- Outcome of `executeApproved`:
  - applied → `approved` (`result_operation_id`, the approver's reason as the decision reason,
    the requester told) and a **「決めたこと」** through the decisions service: important, decided
    by the approver, links `approval` + `bundle` (the record, when it is a まとまり) + `meeting`
    (when the request had one), the department of the request's folder, title
    「<what changed>を承認」, why = the approver's reason, key `<approval id>:decision`. When the
    decisions service refuses (the place), the approval stands and only the refusal's code is
    logged. While 決めたこと is turned off (「使う機能」, `ApprovalServiceDeps.decisionsOn`) no decision is
    made and nothing is logged.
  - `CHANGED_OUTSIDE`, `APPROVAL_STALE`, `VERSION_CONFLICT`, `ACCOUNT_CHANGED`, `NOT_LINKED` →
    `stale`, nothing written; 409 with the code, 「HubSpot 側で変わっています。もう一度お願いし直して
    ください」 and the view.
  - a send that failed or whose answer was lost (`WRITE_FAILED` with an operation, or a state
    other than applied) → `failed` with the operation id; **never retried automatically**.
  - anything else (the plugin stopped or off, the requester no longer a member or allowed, the AI
    stopped for an AI's request) → the refusal as is; the request **stays pending** and can be
    approved after a resume.
- A delegate's approve / send back is written with `onBehalfOf` = the absentee (ledger and the
  view's `outcome.onBehalfOf`; the card: 「Aさん（代わりに承認・本来は Bさん）」). The delegate
  reads with their own permissions: a request in a folder they cannot read is the same 404.
- Send back: the approver, a reason required → `sent_back`, `next_actor` = the requester (their
  「あなたの番」; `sent_back` is not final in the type's version 2). Withdraw: the requester only,
  while pending or sent back → `withdrawn`.
- Never logged: reasons, values, the payload.

## The app

- The card is the app's own (`client/src/features/chat/components/ApprovalCard.tsx`), never drawn
  by a plugin or the AI's text. The reply holds a reference only — data part `data-approval`
  (`client/shared/approvals.ts` `ApprovalCardRef`), stored with the message as `approvals` — and
  the card reads the request by id with the member's **session** each time it is shown (IPC
  `approvals:get`; `approvalStore.ts` + `hooks/useApproval.ts`, loaded on first subscribe — no
  effect). Members are named from the company's member list (`/members`, in main), never ids.
- **Laid out to decide** (owner decision 2026-11-28, UX 12番 案A; the look only — what is approved and every check
  below are unchanged): one column, in the order the approver decides — ① **what changes**, large (「金額」 then
  ~~1,200,000~~ → **1,500,000** ＋25%; a create: 「新しく作る<型の名前>」 and its title, `ApprovalCardParts.tsx`
  `ChangeSection`), then **one folded line each** (`<details>`): the basis 「根拠：『<the quote's first line>』（材料 n）」
  — the quote's first 24 characters, 「…」 when cut or more lines follow (`approvalCard.ts` `quotePeek`, `basisSummary`)
  — opening to the quote and 材料; 「前例（同じ部署・同じ欄の承認）：n 件」; 「似ているお願い（まだ承認待ちのもの）：n 件」
  (only when there are some); an empty one is a single line 「根拠：なし」 / 「前例：なし」 — ② **the duplicate check** (a
  create with similar records, required: 「まず確かめてください：すでにある<型>と同じではありませんか？」 with
  「これと同じ<型>です（作らない）」 per record and 「別の<型>として作る」; that choice holds **for the content (hash) it was
  made on** — content read again with another hash asks again) — ③ **the reason** (required, prefilled with the
  AI's / requester's draft and said so: 「AI の下書きが入っています。直せます」) — ④ ［承認する］（primary）［差し戻す］ in a
  bar **sticky at the bottom of the scrolling view** while the card is on screen (a short screen, a long card), with
  one line beside them: 「先に『同じかどうか』を選ぶと承認できます」 / 「理由を書くと押せます」 / 「中身が変わっていないことを
  確かめて承認します」 (`answerHint`). Someone who may not approve sees no reason box and no bar; the draft shows as
  「AI のまとめ（参考）：…」 / 「お願いした人のまとめ：…」 and the requester gets 「取り下げる」. State lines 「<name>さんの承認待ち」
  (an approval never says 確かめる, owner 2026-11-02) / 「承認されました。HubSpot の金額も … になりました」 / 「差し戻されました：
  理由」 / 「HubSpot 側で変わっています。…」. No jargon (プラグイン / 型 / オントロジー / ハッシュ).
- **What is shown is what is approved**: 「承認する」 sends **the hash of the view the card draws** (`approvals:approve`,
  taken from the same render as the values on screen, never one read at another time); a 409 `CONTENT_CHANGED` shows
  「内容が変わりました。もう一度確かめてください」 and the content the server holds now, and only a press on that sends its
  hash. Folding hides nothing from what is approved: the fixed content is the change at the top, always open.
- **Where it shows** (one component, `ApprovalCard`, owned by `chat`; other places get it through `app/`): a reply
  (`MessageParts.tsx`, with ［大きく開く（タブ）］ — `record.open` of the request, offered only where something handles it,
  so not in a consultation's own window), the request's record tab and a task's prepared things (`AppShell`
  `approvalCard`), and the inbox (`renderApprovalCard`, beside its list; the inbox passes `onDone` there, which reaches the list through
  `finishBeside` and its company-era gate — `notifications.md` "Another company"). `onDone` is called only when the
  server's answer to a press here finished the request (`pressFinished`: approved / sent back / withdrawn / 「同じ」 —
  a write that failed or went stale stays; a press whose answer never came and that a later read shows done does not
  call it either — the card stays, saying what happened), so a list worked through (the inbox, UX 11番) goes on to the next one. The
  inbox has no approve or send-back of its own: the reason is required, so only the card's bar answers.
- **A press whose answer never came** (offline, a 5xx: it may or may not have reached the server; owner 2026-11-28):
  the card never says 「開き直すと分かります」. It reads the request again by itself (`approvals:get`, at once, then after 2,
  5 and 8 s: `src/features/chat/unknownResult.ts`, `hooks/useUnknownResult.ts`) and judges the press by the state it moved
  from: moved → the state line says what happened (nothing is called done before a read shows it); still pending is
  **never final before the last read** (an approve awaits its outside write before its state moves — Codex review), so
  only the last read's 「まだ」 gives 「確かめました。承認はまだ届いていません。もう一度押してください（…二重にはならず…）」 and
  the buttons back. The unknown press is kept per request (`unsureOf`, memory only), not per card: a card shown again or a
  second card of the same request offers no press either. While nothing can be read the
  message says so beside the card with ［結果を確かめる］ (one more read, never a send). Meanwhile no press is offered
  (approve, send back, withdraw, 「同じ」), so nothing is sent twice; a second approve that lands anyway is refused by the
  server (`NOT_PENDING`, used once). Tests: `src/features/chat/unknownResult.test.ts`, `tests/ui/approval-card.spec.ts`
  「a press whose answer never came」 (`approval-card-ui.html?offline=1&landed=1|recover=auto|late=1|twice=1`).
- IPC (`client/electron/features/approvals/ipc.ts`, session only): `approvals:get`,
  `approvals:approve`, `approvals:sendBack`, `approvals:withdraw`.
- AI tools (`client/electron/records/tools.ts`, read only, offered when the `approval` type
  exists): `approvals_list { scope?, state? }` and `approvals_show { id }` (puts the card in the
  reply). An operation tool whose answer is `approval-requested` puts the card in the reply
  instead of an operation card, and tells the AI nothing was written and it cannot approve
  (`approvalSummaryForAi`). The update and create tools take an optional `basis { meetingId?,
  quote? }`.

## Skills asked to be shared (「管理する人に頼む」, design 2026-12-11 §3-4 step 10)

A company **with** the shared folder (the shelf's 公開のお願い is for one without it). A Skill kept on this PC only
(「自分だけ」) whose member may not share it at its place asks the place's checker: a department's 部署の管理役
(`skillShareApproverRule` → `dept_manager`), the company root's 管理者 (`admin`). Only the company root and a
department's top `.claude/skills/<name>` are places (`shelfPlaceOfSkillFolder`).

- **The request is an approval** (`operation` `skill.share`, `SkillSharePayload` built by `skillSharePayload` in
  `shared/core/approvals.ts`): the place, the name, the version (`shelfVersionOf`) and **every file's bytes** in the
  fixed payload, so the hash covers exactly what is placed. `POST /skill-asks` (`requestSkillShare`): only someone who
  may not change skill files there (`SKILL_ASK_NOT_NEEDED` otherwise), the shelf's upload rules, secrets and outputs
  (`checkSkillAsk`); a member's new ask of the same Skill makes their open one `stale`. `GET /skill-asks`: the member's
  own asks (`MySkillAsk`).
- **What the approver sees is everything placed** (Codex review of step 10): every file is shown **in full**
  (`SkillShareView.files[].text`; SKILL.md open, the others folded, each scrolling inside the card). So only text can
  be asked about: `skillShareShowProblem` refuses a file that is not UTF-8 or holds a NUL (400 `SKILL_ASK_NOT_TEXT
  { paths }`) and more than `SKILL_SHARE_SHOWN_BYTES` (1 MB) in all (400 `SKILL_ASK_TOO_LONG`); the app asks the same
  first and says why at the ask button (`skillAsk:state`'s `askRefusal`, the button disabled; `skillAsk:ask` sends
  nothing), with `skillShareShowText`'s sentence.
- **Asked from where it stands**: `skillAsk:state` / `skillAsk:ask` refuse a Skill when a step from the company folder
  to its folder (department, `.claude`, `skills`, the folder) is a link or a file (`SKILL_ASK_LINKED`), checked before
  and after the read — the place and name come from the path, so a link would send another place's Skill (Codex
  audit #12). Each folder and file is read bound to what was looked at (`readSkillFolderBound`, `verified-files.ts`:
  one swapped for a link while read → `SKILL_ASK_LINKED`), and a hard-linked file is refused (`HARD_LINK_MESSAGE`;
  Git never makes hard links). Test: `client/tests/ipc-skill-asks.test.ts`.
- **Only an app that shows the card sees one** (released apps would approve it through the plain route and never
  place it): the app says `X-ACB-Approval-Kinds: skill-share` (`APPROVAL_KINDS_HEADER`, `approvalKindsOf`) on
  `approvals:*`, the AI's record API and 決めること; without it `GET /approvals` (both route sets) and `GET /me/decide`
  leave such requests out and `GET /approvals/:id` answers 404. The plain `POST /approvals/:id/approve` refuses one
  (409 `SKILL_ASK_NEEDS_APP`), whatever the app; it is approved only by `POST /skill-asks/:id/approve { hash, reason }`
  (the same checks, `approve(…, { skillShare: true })`, which in turn refuses anything else: `NOT_A_SKILL_SHARE`).
- **Approve without execute; placed once, never over a newer one**: approving records the decision only; the approver's
  app places the files (`skillAsk:place`, `electron/features/skill-shelf/asks.ts`):
  1. `GET /skill-asks/:id/files` (with its `state`) — refused 409 `SKILL_ASK_PLACED` once placed and 409
     `SKILL_ASK_SUPERSEDED`, pending or approved, when a newer request for the same place and name was approved
     (`skillShareStatus`: an older content never replaces a newer one). Newer = made later; found **by where it lands**
     — the approval's `skill_destination` field (`skillShareDestination`: `<place>/.claude/skills/<name>`, approval
     type version 6), every page read, never a company-wide capped scan (Codex review 2: a 2,000-row window let an old
     request become placeable again);
  2. `verifySkillShareFiles` **computes the approval hash again** from the downloaded bytes (its own sha256 of each)
     and the place, name and version (`skillSharePayload` + `approvalPayloadCanonical`, the server's construction) and
     requires the hash the card showed — another byte or another place cannot pass with hashes the answer supplies —,
     plus the paths, sizes and the version, before anything is sent or written;
  3. `POST /skill-asks/:id/approve` with that hash, only while pending (approved: placing again, not approving twice);
     the approval itself refuses a superseded request (409 `SKILL_ASK_SUPERSEDED`, checked in the same synchronous
     stretch as the write, so an older pending request never becomes approved over a newer approved one);
  4. on disk, no link anywhere (`placeIsSafe`): `.backups` a real folder or absent, and every step from the company
     folder to the Skill's folder — department, `.claude`, `skills`, the folder itself — a real folder or absent
     (`SKILL_PLACE_LINKED`), asked before staging and **again right before each change** (after the approval's wait,
     before `.backups` is made, before the old folder is moved and before the rename); staged in `.backups/`, a folder
     already there moved to `.backups/` (`skill_ask_replaced`), renamed into place. **Right before** the first change at
     the place the app asks `GET /skill-asks/:id/may-place` (approved, not placed, not superseded; 409 otherwise →
     nothing at the place changes);
  5. `POST /skill-asks/:id/placed { hash }`: the ledger's `skill_placed` entry (`SKILL_PLACED_ACTION`, no state
     change, nobody told; once — a second answers `already`; superseded → 409). A 409 `SKILL_ASK_SUPERSEDED` here (a
     newer one approved between may-place and now) **takes the placement back**: the placed folder to
     `.backups/<stamp>_skill_ask_superseded`, the folder that stood there renamed back, the private mark kept. Only
     after the server took it is the local private mark taken off.
  The next sync shares it; the push checker still decides.
- **［もう一度置く］ is the server's**: the card offers it whenever `skill.viewerMayPlace` (approved, not placed, not
  superseded, the viewer qualifies), so a placement that failed or whose answer was lost is offered again when the card
  is opened later. The state line says placed / not placed yet / superseded.
- **断る** is send-back: the reason reaches the requester (`MySkillAsk.reason`, the Skill screen's line).
- Tests: `server/tests/integration/skill-asks.test.ts` (full text, not text / too long, placed once, superseded, the
  header gating and the plain approve), `client/tests/ipc-skill-asks.test.ts` (recomputed hash: other bytes, another
  place; links at `.backups`, `.claude`, `skills`, the folder and one made during the approval; the ask refused; placed
  told; may-place refused → nothing changes; placed refused → taken back), the server's 「an older content never
  replaces a newer one」 (approve refused, files refused while pending, found past 2,100 other approvals), `decide-watch.test.ts` / `approval-tools.test.ts` (the header), `tests/ui/approval-card.spec.ts` 「a Skill asked
  to be shared」, `tests/ui/skill-layout.spec.ts` 「a Skill only the member uses…」 (each guard mutation-checked).

## Not yet

The list screen (「あなたの番」, milestone 5); file materials at a commit; a persisted claim for a
crash between approving and recording the result (today: serialised in this server, CAS on the
version; a create is never re-sent anyway); retention of approval texts (G8 decides for mail).

## Tests

`server/tests/integration/approvals.test.ts` 「one pending create per source」 (two members asking
at the same moment — each held at the plugin's await until the other arrives — make one pending
request and the second is told who asked; a request the requester cannot read is neither met nor
mentioned and the similar list shows each viewer only what they read — mutation-checked: the merge,
the reader filter, the reading rule, the check moved out of the transaction, the similar list's
reader), and `server/tests/integration/approvals.test.ts` (against the fake HubSpot; each guard

mutation-checked: no AI route and a token is no session, wrong / old hash, no reason, HubSpot
changed → stale, not the requester / not another department's manager, used once → one PATCH,
readers, precedents readable incl. counts (record and request separately), dedupe, AI stop,
retention clears only the text, CROSS, an absent approver's delegate only during the absence and
only what they read, recorded 代わりに), `server/tests/integration/plugin-operations.test.ts`
(prior → 202), permission matrix rows + `CROSS`, `company-scoped-sql.test.ts`,
`client/tests/approval-tools.test.ts`, `client/src/features/chat/approvalCard.test.ts` (the folded basis line, the
hint beside the buttons, which answers finish a press), `client/tests/ui/approval-card.spec.ts` (the shown hash is
sent; content changed after the card was drawn is shown again and each approve sends the hash that was on screen —
mutation-checked with the hash taken from the first read; 「別」 asks again on new content; the bar stays at the bottom
of a short screen; ［大きく開く（タブ）］ only where a tab opens; `onDone` only on a finished press; no approve button for
a non-approver).
