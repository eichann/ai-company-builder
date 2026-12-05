---
paths:
  - "server/src/services/outside-works.ts"
  - "server/src/services/outside-polls.ts"
  - "server/src/routes/outside-works.ts"
  - "server/src/ports/outside-works.ts"
  - "server/src/adapters/sqlite/outside-works.ts"
  - "server/src/db/schema/outside-works.ts"
  - "server/tests/integration/outside-works.test.ts"
  - "server/tests/fixtures/plugins/sample-inbox-desk/**"
---

# Outside works: a read and one draft pinned to one outside subject

Design memo 「外の出来事を受け取る口の設計（案）」 第3版 §4-2 – §4-4, §5, §8, §11 step 3 (owner-approved 2026-12-01).
The first job is a CS reply draft: read the customer's thread, write **a draft** back; a person sends it (the
connector declares no send). **No service name in this code** (D13): the subject, the calls and the stale codes are
the business plugin's declaration (`works`), the shapes the connector's (`calls`, `result`, `polls`). The server clock
runs the poll (design §11 step 6, 2026-12-03: "Reading the events list").

## The declaration (`works`, contract 3 business plugin; `parseWorkUses`, checked by `combineUse`)

```yaml
works:
  reply:
    label: 返事の下書き
    subject: thread_ref              # the write's required `kind: id, class: normal` input naming the subject; the read's {id}
    read: read_thread                # a read call the plugin uses, with {id}
    version: thread_version          # a plain field the read returns (class normal, keep pointer)
    write: create_draft              # an act call the plugin uses (idempotency: header); the connector must declare `result`
    version_input: based_on_version  # the write's required `kind: id` input carrying the version the draft was made from
    stale: { regenerate: [THREAD_CHANGED], stop: [THREAD_REPLIED, THREAD_CLOSED] }   # the write's refusal codes
    start_on: [mail_arrived]         # optional: the connector's events that start one (each with `subject` as a required id field)
    procedure: steps/reply.md        # optional: the AI's procedure, a step file of the package ("The procedure")
```

Closed choices and plain names only (owner rule §8-1). Combined into the manifest's `works`. `combineUse` also refuses a
work whose write is not `nature: internal` or carries `decision: true` (**a work writes a draft — never a send, money or
an irreversible write**), has `{id}` in its path, or takes any `kind: id` input besides `subject` and `version_input`
(every id it sends is pinned by the server).

### Reads around a work (`shared/core/plugin-work-context.ts`; the server: `services/outside-works.ts` `context`)

Design memo 「外から届いた仕事に相手を固定した読む道具」 第3版 (owner-approved D1–D6, 2026-12-05). PR1: the declaration;
**PR2: the server** (below, "Reading around a work"); **PR3: the app's tools** (`ai-turns.md` "An outside work's run"); PR4 a business plugin using it. A kind of
work may add:

```yaml
    whose: person_ref                    # a plain id field at the top of the work's read answer: whose work it is
    limits: { reads: 20, chars: 150000 } # within WORK_CONTEXT_LIMITS_MAX (25 reads, 200,000 chars); absent = the maxima
    context:                             # at most WORK_CONTEXT_MAX (20) names; not `read` / `whose`
      person: { label: 本人, call: diagnose, id: whose, owner: person_ref, send_whose: person_ref }  # the person's own data
      entry:  { label: 申込, call: entry_status, id_from: [read.entries.entry_ref, person.plan_ref], owner: person_ref }
      manual: { label: 取説, call: manual, part: search }                              # about nobody
```

- **The person is the server's** (from the read answer's `whose` field, `workWhose`), never the inquiry's text or the
  AI's. A person's read (`id: whose` / `id_from`) needs the work's `whose` and an `owner` field; the answer is handed on
  only when `owner` is exactly the person (`ownerMatches`).
- **`send_whose: <input>`** (optional, a person's read only): an id input (`kind: id`) of the call, never `id`, that
  the server also fills with the work's person — never the AI (`WORK_INPUT_PINNED`) — so an outside system that checks
  the owner itself answers another person's data as not found (defense in depth, 2026-12-05). It is the one id input
  besides `{id}` a person's read may have; an outside's refusal (`NOT_FOUND`, `INVALID_ID`, any failure) is handed on
  as `failed` with no data and adds no ids. The `owner` check stays: it is the core's own.
- **One hop**: `id_from` names fields of the work's read (`read.<field>` / `read.<list>.<field>`) or of an `id: whose`
  read — never of an `id_from` read or a subject-less one. An id is readable through a name only when seen in **that
  name's** sources (`workContextIds` remembers ids only with a person, and from a `whose` read only when it is theirs;
  `contextIdSeen`).
- **`combineUse` refuses** (`workContextProblems`): a call the plugin does not use, a work's read or write, an `act` or
  `search`; a person's read that is not a `read` with `{id}` (a document's `cite` is built from the raw answer), has
  another required input or any other `kind: id` input than `send_whose`'s (the server sends `{id}` and that alone), a
`send_whose` that is not an id input of the call (or is `id`, or on a read about nobody), or whose `owner` / `whose` / source field is not a top-level (or
  one-list) `keep: pointer` field that is neither sensitive nor `outside: true`; a subject-less read with a person's id
  (`{id}` on a `read`, any `kind: id` input but a document page's own), any personal or sensitive input or field, or a
  `who` without `ai` (the work's widening of `who`, D2, is for a person's reads only). `limits` above the maxima are
  refused, never clamped.
- **Not the core's to see** (memo §1-3): that `whose` holds only a confirmed person and `owner` the true owner — the
  FDE's tests and the outside system's promise. Likewise a subject-less read's `normal` text input (a search word) is
  the AI's to type: "nothing personal in" rests on the declaration's classes, not on what the AI writes there.
- `workContextIds` adds nothing from a work read answer that names another person (or none) than the one fixed.
- Test: `tests/unit/plugin-work-context.test.ts` (each refusal and pure rule mutation-checked; `!own(call.inputs, 'id')`
  is a second layer: a connector with `{id}` and no `id` input is already refused by `parseRequest`).

#### Reading around a work (the server, PR2)

`POST /api/records-ai/outside-works/:workId/context/:name { id?, input?, cursor? }` (`aiReads`) → `{ answer:
PluginCallAnswer }`. **Only the work's own live run** (`routeRefusal` lets the run's token reach its own work's
`…/context/:name`; the service asks `ownRun` and the run core's fence at the generation the token carries): a
consultation's AI — the member's own included — gets `NOT_IN_STEP`, and reads no more than before through the generic
call routes (owner decision D2). In order, each refusal sending nothing:

1. The work (`workFor`, the handover's `handedRefusal`), the run (`ownRun` + `aiRuns.writeFence` at `runGeneration`),
   **the plugins the run is pinned to** — the run's procedure keeps `uses: { pluginId, fingerprint }`
   (`<business>+<connector>` fingerprints, `AiRunProcedure.uses`, set at every claim; a claim again on another pair:
   `PROCEDURE_UNAVAILABLE`) and it must be the installed pair now (409 `PROCEDURE_UNAVAILABLE`; a run claimed before
   this has no `uses` and reads nothing around its work) —, `open` (`WORK_NOT_OPEN`), the draft's wait, a read of this
   attempt first (`seen_version`; 409 `WORK_READ_FIRST`), the name in the pinned declaration (404
   `CONTEXT_NOT_DECLARED`), one read of the work at a time (409 `CONTEXT_BUSY`, in this process), the reads not stopped
   (409 `CONTEXT_WHOSE_CHANGED`).
2. **`{id}` and inputs** (and `send_whose`'s input: the work's person, on both kinds): `whose` → the work's person, the AI sends nothing (an `id`, `input` or `cursor` → 400
   `WORK_INPUT_PINNED`); `from` → `{ id }` only, an id remembered **for this read's own sources at the current
   generation** (`contextIdSeen`; else 403 `CONTEXT_ID_NOT_SEEN`, never saying which would do); either without a person
   → 409 `CONTEXT_NO_SUBJECT`. `free` → its declared inputs (`input`, a page's number as `input.id`; `cursor` on a list
   with one), the part from the declaration.
3. **The limits** (memo §5-4, D4): `reserveRead`, a compare-and-set on `reads_used < reads AND chars_used < chars`
   (`workContextLimits`: the declaration's, else `WORK_CONTEXT_LIMITS_MAX`) → else 429 `CONTEXT_LIMIT`; given back
   only when nothing went out. **A kind with `context` counts its own read too** (and its read is one at a time, 409
   `CONTEXT_BUSY`); a kind without one reads as before (no count, no busy).
4. **The calls' gate** (`plugin-calls.ts` `read`) with a **`WorkReadPermit`** — made only here, never from a request:
   `personLinked` (a person's read whose `who` lacks `ai` passes when the member passes it **as a person**, at the
   first check and before every send — D2; the AI stays the AI for the stops and the logs), `dropSensitive` (sensitive
   fields left out, lists' entries too — D3), `fingerprint` (the gate reads with exactly the pinned pair's declaration
   — its path and its fields' classes —, never another loaded meanwhile: `PROCEDURE_UNAVAILABLE`), `check` (the work's
   own synchronous checks, `workMoved`: still a member, the records on, the call's `who` again — as a person where D2
   applies —, open, same attempt and connection, the generation, the person and no stop, the draft's wait, the pinned
   pair and the installs — `installsSame` reads the install rows synchronously —, the run held at its generation and
   its 15 minutes) asked before every attempt, **once more right after the key was revealed** (the connector's
   `lastCheck`, no await before the send) and **again in the way out after its host lookup** (`UpstreamRequest.
   beforeRequest`, the HTTPS adapter's await: refused there as `stopped`, never retried), `sent` (whether it went out;
   a stop in the way out counts as gone out — the safe side for the count).
5. **After the answer**: `plugins.active` (an await) for the pinned pair, then one synchronous stretch: `workMoved`
   again (409 `CONTEXT_MOVED` with `reason`, no answer — the access log has its line), the characters counted
   (`addChars`, also when not handed on), a failure handed on as is, an answer over `WORK_CONTEXT_ANSWER_MAX` (60,000
   characters as kept) → 413 `CONTEXT_TOO_LARGE`, a person's read whose `owner` is not exactly the person → 409
   `CONTEXT_OWNER_MISMATCH` (nothing of it handed on or remembered), then a `whose` read's ids for its `from` reads
   (`workContextIds`, at most `WORK_CONTEXT_IDS_MAX` per work).

**The work's read** (`read`) takes part: from its run it is fenced at the token's generation and pinned to `uses`
(`PROCEDURE_UNAVAILABLE`), the same `workMoved` before every send and after the answer (409 `WORK_MOVED` with `reason`, no
answer). A kind with `whose` / `context`: the read **starts a new generation** (`nextContextGeneration`: every
remembered id goes, also when the read then fails), and after an answer of that generation, in one transaction
(`settleWhose`): no person known → the answer's `whose` becomes it (`setWhose`, once); known and the answer names
another or none — **any answer that came back `ok`, an object or not (null, a list: none), and also one refused after it
came back (`WORK_MOVED`, `PROCEDURE_UNAVAILABLE`; `stopIfAnotherPerson`)** → **the reads around it stop for good** (`stopContext`: `context_stop = WHOSE_CHANGED`, the generation
moves on, the ids go; D5 — the work's read and draft go on, a person takes over the rest); else the ids its `id_from`
sources show (`workContextIds` from `read`).

**Stored** (`migrateOutsideWorkContext`, additive; triggers replaced on every start): `outside_works.whose_ref` (set
once: `outside_works_whose_fixed`), `context_stop` (never cleared: `outside_works_context_stop_kept`),
`context_generation` (never back: `…_generation_forward`; moved on by the trigger `outside_works_context_moved` when
the state leaves `open` or the attempt changes, which also removes the ids), `reads_used`, `chars_used`; table
`outside_work_context_ids` (company, work, generation, source, field, value — ids only; a row of another company's work
refused by a trigger). The clock's tick also removes ids of works not open, stopped or of an older generation
(`pruneContextIds`, a second layer). An older server ignores all of it.

**The claim's answer** adds `context: OutsideWorkContextShape[]` (name, label, kind, a free read's declared inputs,
`cursor`) from the pinned declaration, only when the run's `uses` is the installed pair (left out otherwise: the app
builds no tool). **The access log** keeps a single answer's own ids too (`pointersOf` over `data`; before 2026-12-05
only a list's entries).

**Not guaranteed** (memo §1-3, §7): that `whose` holds a confirmed person and `owner` the true owner (the FDE's tests
and the outside system's promise); a server stopped right after a send may leave no access-log line (as every read).
Tests: `tests/integration/outside-work-context.test.ts` (I1–I11, I13, I15–I18 of the memo against a fake outside system,
each guard mutation-checked), permission matrix row + the record token's CROSS note, `company-scoped-sql.test.ts`.

## A work (`services/outside-works.ts`, tables `outside_works`, `outside_work_writes` behind the handle `outsideWorks`)

- **Started** by a person who passes the read call's `who` (`POST /plugins/:pluginId/outside-works { work, subject }`;
  the subject an `EXTERNAL_ID_RE`); they are its **responsible member**. It is bound to the connector's connection
  of that moment (`connection_id`): after a new connection (another outside account) it is never read, written or
  reconciled (409 `WORK_CONNECTION_CHANGED`) — the same ids may name something else there. Only they and their AI read or write it;
  anyone else (another member, another member's AI) gets the same 404 `WORK_NOT_FOUND` as a work that does not
  exist. Owners / admins may `GET` it and reconcile it.
  A person cannot start one on a thread an event already opened a work of that kind for on the same connection
  (409 `WORK_ALREADY_OPEN` with that work's id: no second draft for one thread).
- **A work's read is used only inside a work**: `plugin-calls.ts` `read` refuses a call that is any work's `read`
  (403 `CALL_IN_A_WORK`) unless asked by `outside-works.ts` (`inWork`), so the generic call routes
  (`/plugins/:pluginId/calls/:call`, the AI's too) cannot point it at another subject.
- **Pinned**: the read goes through the calls' gate (`plugin-calls.ts` `read`: step, records switch, `active()`, AI
  stops, `who`, pace, account, access log) **with `{id}` = the work's subject**; the write's subject and
  version inputs are **filled by the server** — a caller naming either gets 400 `WORK_INPUT_PINNED`. The version
  the read returns is kept (`seen_version`, a compare-and-set on the open work and its attempt); no read, no write
  (409 `WORK_READ_FIRST`).
- **The write** (`plugin-calls.ts` `act`: the same gate, then one POST, never retried there): its idempotency key is
  `acbw_` + sha256(`<work>.<version>.<attempt>`)[:48], **stored with the hash of the inputs before it is sent**
  (`UNIQUE(company_id, work_id, attempt)`). The same attempt again: other inputs → 409 `WORK_RETRY_SAME_INPUT`
  (never sent under that key); the very same inputs only after a 429 (`rate_limited`, the same key — **an attempt with a write keeps that
  write's version**: a later read does not move `seen_version`, and the write is rebuilt from the stored version); a
  write being sent by this process → 409 `WORK_WRITE_IN_FLIGHT`; a write left `pending` by a stopped server (not in
  this process's in-flight set) is **looked up**, by the next write or by reconcile, never re-sent (one server
  process: a second process would need the in-flight mark in the database). Refused before anything left ACB (the gate, a stop): the stored write goes.
- **Outcomes**: applied → `drafted`. A lost answer or a 5xx → looked up by the key (the connector's `result`, `{id}` =
  the key, as `system`): `applied` → drafted; anything else → `needs_person` (`unknown-result`) — **never a blind
  re-send**; `POST /outside-works/:workId/reconcile` asks again. A `stale.regenerate` code at attempt 0 → the work
  goes to attempt 1 with no version (read again: the new version makes a new key, so "same key, other inputs" never
  happens); at attempt 1 → `stopped` (`moved-again`). A `stale.stop` code → `stopped` with that code. Any other
  refusal → `needs_person`. The attempt is stored, so a restart or another PC never loops.
- **No body is stored**: a write keeps its key, version, attempt, the inputs' hash and the outside's code. States have
  no CHECK; an unknown one is shown as stopped; only this service changes them.
- Triggers: a work never changes its company, plugin, kind, subject or responsible member; a write never changes what
  it was; a write belongs to a work of its own company.

## The handover (2026-12-04; design memo 「外から届いた仕事を優先順で引き継ぐ」, owner decisions: 5 minutes, at most 3, the day's cap for the whole list, absences skipped)

A kind's events may go to an **ordered list**: the responsible member and up to two backups
(`outside_work_routes.backup_user_ids`), with a wait (`handover_minutes`, 1–10, default 5). No PC is watched: time alone
widens the list, and a member absent today or no longer allowed is skipped at once.

- **The route** (`setRoute`): `backupUserIds` / `handoverMinutes` left out keep what is stored (an older admin page), the
  defaults for a new route; a list naming the responsible member again is refused (400 `BACKUPS_INVALID`, never trimmed),
  a wait out of range 400 `HANDOVER_MINUTES_INVALID`. Turning on checks **every** member of the list against the read's
  `who` as a person and as their AI (400 `BACKUP_NOT_ALLOWED` with the `userId`); the route view says
  `backup-not-allowed` when one no longer passes. The route is read again in the save's transaction (409
  `ROUTE_CHANGED` when someone changed it meanwhile). Each change is a `work-route` history line with the list and wait.
- **A work copies the list and the wait** when it is made (`outside_works.candidates`, `handover_minutes`; null: one
  member, the work is theirs from the start — nothing changes for such works). Its `responsible_user_id` is the first
  candidate until someone takes it.
- **Who may take it now** (`shared/core/outside-work-handover.ts` `mayTakeOutsideWork`, through the service's
  `takeAsk`): among the candidates that count — not absent today (「代わりの人」: `delegation(...).coverOf(u) !== null`,
  a stopped cover too; the company day of now) and still allowed the read as a person and as their AI — the k-th may take
  it from `(k − 1) × wait` after the work was made. An absent member may not take it themselves; their delegate gets
  nothing (they may not be allowed the read).
- **Taking it, once** (the claim, `services/ai-runs.ts` `claimSubject`): the run core first asks the subject's
  `claiming` hook **before any run is looked at or changed** — a work another member took meanwhile, or one not open, or
  past the draft's wait, is refused there (`WORK_NOT_FOUND`: the loser learns nothing of the winner's run and nothing is
  changed); then, with the run, `claimed` takes it: `outsideWorks.take` sets `responsible_user_id`, `taken_at`,
  `taken_rank` (the rank in the copied list) by a compare-and-set on `taken_at IS NULL`. After that only the one who took
  it may claim it again. `GET /me/outside-work-turns` lists, beside the member's own works, the untaken works naming them
  that they may take now (`untakenFor`, `takeable`); never a body, never another candidate.
- **The table holds it** (`migrateOutsideWorkHandover`, the triggers replaced explicitly on every start): company,
  plugin, kind, subject, connection, candidates and the copied wait never change; `responsible_user_id` / `taken_at` /
  `taken_rank` change only once, on a work with candidates, open and untaken, to a candidate at their rank, with
  `taken_at` set — never back (`outside_works_taken`, null-safe).
- **Read and write**: a work with candidates is read and written only through the live run of whoever took it — never
  by hand, never before it is taken (`handedRefusal` → 403 `NOT_IN_STEP`).
- **Unchanged**: the 15-minute run limit (from the run's first claim) and the 30-minute draft wait (from the work's
  making) — a handover never extends either; an untaken work past its wait goes to a person under the
  first candidate who counts then (not absent today, still allowed; taken at that rank in the same transaction — owner
  decision 2026-12-04), under its first candidate when none does.
  A later event about the same subject joins the open work of the kind whoever took it (`openEventWorkAbout`). The day's
  cap counts the kind's works, the whole list together.
- **Personal data**: the customer's question and the student's status may pass through the PC of any candidate (the
  one who takes it); the admin console says so where the list is set.
- Tests: integration "the handover: …" (the route, time widening the list, the race — the loser gets the bare
  `WORK_NOT_FOUND` and no run —, read / write only by the taker's run, absences and lost permissions skipped, joining and
  the 30-minute wait, the trigger) — each guard mutation-checked.

## From an event to a work (`routeEvents`, the server clock; table `outside_work_routes`)

- **Who is responsible** (owners / admins, `PUT /plugins/:pluginId/works/:work/route { responsibleUserId, enabled }`;
  `GET /outside-work-routes` with each kind's `problem`: `not-set` / `off` / `plugin-not-running` /
  `responsible-not-allowed`, and `auto-run-company-off` / `auto-run-member-off` (2026-12-04: the works are made, but
  the responsible member's app starts none — the company's `autoRun.enabled` is off, or the member's own 自動で進める;
  `autoRunOf`, composition; the routing itself never looks; integration "the route view says why the AI does not
  start"); a stored route of a plugin that does not run stays listed): one member per kind of work,
  who must pass the kind's read `who` **as a person and as their AI** (their AI works it) — checked when set and again
  on every tick. Turning on from off sets `enabled_at`: **only events received after it, and that happened outside at or
  after it (`occurred_at`), start works** (owner decision 2026-12-03, 途中から: no backlog floods anyone, however many
  pages of old events a poll brings in later; events that happened while it was off are never picked up). An event
  received after it that happened before it is marked `before-start` by the routing (`markBeforeStart`, a
  compare-and-set on `received`) and never looked at again — this trusts the outside's clock: a service running slow
  leaves the first minutes' events to a person, which is the safe side; events received while it was on but held (plugin not running, member not allowed) wait and come
  later, 50 a tick, unless the 30-day cleanup took them. Turning off never checks anything (its member may be gone).
  **An event starts one work**: turning on a kind is refused (409 `START_ON_TAKEN`) while another kind on the same
  connector with one of its `start_on` events is on. Each change is a `plugin_history` line (`work-route`).
- **The routing** (the server clock, every company, **no AI**): each enabled route — **read again after the plugin's
  `active()` await** (a person may have turned it off and on meanwhile), from there one synchronous stretch: the
  `before-start` marking, then its events of its `start_on` types, on
  the business plugin's connector and current connection, state `received`, after `enabled_at`, oldest first,
  `ROUTE_EVENTS_PER_TICK` (50) a tick. The subject is the event's field named `subject` (a plain id; otherwise the event
  is marked `unroutable`, never looked at again). **In one transaction**: the work is made for the responsible member
  (`created_by` `event`, `event_id`) — or, when a work of that kind about that subject is still open on the same
  connection with the route's current member, the event goes to it (no second draft for one thread) — **and the event is marked `routed` with `routed_work_id`**, a compare-and-set
  on its state (a second tick rolls back). An event starts a kind of work once: the unique index on
  `(company_id, event_id, plugin_id, work)`. Nothing while the business plugin does not run or the responsible member
  may not read: the events wait, the route shows why. An event whose transaction fails otherwise is logged (ids only)
  and marked `unroutable`, never holding up the company's clock.
- **The day's cap** (`outside_work_routes.daily_cap`, default `OUTSIDE_WORK_DAILY_CAP_DEFAULT` 50, owners / admins set
  1–`OUTSIDE_WORK_DAILY_CAP_MAX` (1000) with the route, `dailyCap`; else 400 `DAILY_CAP_INVALID`): works a kind's events
  start per company day (`DEFAULT_COMPANY_TIME_ZONE`, from 00:00), counted inside the write's transaction. Over it the
  event and the ones after it **wait** (`received`, in order; never dropped) until the next day or a higher cap; an event
  that joins an open work does not count. The route view says `dailyCap`, `madeToday`, `waiting` (events not taken yet)
  and `problem: 'daily-cap-reached'`.
- **Retention** (`webhooks.md`): the 30-day cleanup never removes an event still waiting for an enabled route (state
  `received`, of the route's `start_on` and connector as last set — `outside_work_routes.start_on` / `connector_id` —,
  after its `enabled_at`), nor one whose work is `open`, `stopped` or
  `needs_person`.
- **Who sees what** (design §9): `GET /outside-works?scope=mine` — the member's own works (as responsible);
  `scope=all` — owners / admins. 100 a page, newest first; `&pluginId=` (one business's) and `&before=` (`nextBefore`)
  narrow **before** the page is cut and never widen the scope (管理画面の整理 段0). Operational facts only (subject id, state, status, attempt, who started it, times):
  never a body (none is stored); the thread itself is read only through the work, by its responsible member's AI.
- **「片付け」** (`POST /outside-works/:workId/close`, the responsible member or an owner / admin): a work that is
  `stopped` or `needs_person` becomes `closed` with who and when (`closed_by`, `closed_at`), after a person looked at
  the outside side. An `open` work only by an owner / admin (one its member can no longer work: they left, another
  account); never while its write is being sent (409). Its events may then go.

## Reading the events list (`services/outside-polls.ts`, cursor in `outside_poll_cursors` behind the handle `webhooks`)

`POST /plugins/:pluginId/polls/:poll/run` (owners / admins; the business plugin using the connector): the connector's
declared poll (`GET <path>?<cursor param>=`) answering **the same envelopes as the webhook endpoint**
(`readOutsideEnvelope` with the connector's typed events, `webhooks.md`); each kept once through the same `take`
(`endpoint_id` NULL: an event that also came by webhook is a duplicate); an undeclared type or a test is skipped and
counted, a malformed entry counted. **The cursor moves only after the page was saved**; over a limit it stays. Ends at
the list's end, `POLL_MAX_PAGES` (10), a refusal, or 410 `CURSOR_EXPIRED` (told, nothing reset). One run per company
at a time (in memory; one server process). Read as `system`; every page asks `active()` again.

- **The server clock** (`runDue`, wired as the clock's `pollOutsideEvents`, before the routing on the same tick; no
  AI): the declared polls of the connectors that an enabled kind of work's business plugin uses, each when its `every`
  has passed since its last run (less 30 s: a run is stamped when it ends, so an `every` equal to the clock's tick
  would otherwise fall just short and run every other tick), whatever that run's end (`outside_poll_runs`: `polled_at`, `ended`, kept by every run —
  the admin's too — in a `finally`; a run that throws is kept as `failed`). At most `POLLS_PER_TICK` (2) polls a company
  a tick, `CLOCK_POLL_PAGES` (3) pages each (the admin's run: `POLL_MAX_PAGES`): the clock awaits companies one after
  another. Which ones (`pickDuePolls`): never-run first, then the longest waiting — the cap defers a poll, never starves
  it (`tests/unit/outside-poll-schedule.test.ts`). Nothing while the company's run
  is going (the same lock). Two business plugins on one connector read its poll once.
- **A failure is shown, never reset**: a run that ended `failed` or `cursor-expired` gives the route `problem:
  'poll-failed'` (the admin's 「外から届く知らせ」 says so) until a run ends otherwise; the clock tries again at the next
  `every`, the cursor stays.

## The responsible member's PC (run subject `outside-work`, `services/outside-works.ts` `runSubjects` / `turns`)

An event-started work is run by its responsible member's app with its local AI (never on the server), through the run
core (`services/ai-runs.ts`, `ai-turns.md` "Execution runs on the server"): subject kind `outside-work`, id the work's,
step `outside-work` (`OUTSIDE_WORK_RUN_STEP`, `shared/core/ai-runs.ts`). Generations, the lease and renew, fencing and
the emergency stop are the run core's.

- **The write's inputs** (2026-12-03): the claim (`outsideWorks.claim` → the run core's `claimOutsideWork`, a
  closure) answers `write: { inputs }` (`OutsideWorkWriteShape`, `shared/types/outside-works.ts`): the write call's
  declared inputs of the business plugin installed then — name, label, kind, required, `choices` / `min` / `max` —
  **without the subject and version inputs** (and any `kind: id`). Left out when it cannot be read; the app then
  starts nothing and gives the run back (`WRITE_SHAPE_UNREADABLE`, temporary). The app builds the AI's
  `outside_work_write` input from it, closed (`outside-work-tools.ts` `writeInputSchema`): no other name, numbers and
  true / false as they are, a text 1–2000 characters. The server still checks every value against the plugin
  installed at the write (a declaration changed after the claim: refused there → `needs_person`). Tests: the
  integration test "the write's inputs" and "listed for its responsible member…", `client/tests/outside-work-runs.test.ts`.
- **The procedure** (2026-12-03): a kind may name `procedure: steps/<name>.md` (`WorkUse.procedure`, a step file of the
  business plugin's package — the package is refused when it is missing; `plugin-package.ts`). The run is pinned to it
  at its first claim (`runSubjects.resolve` → `ai_runs.procedure.pin`, `{ source: 'plugin', pluginId, version,
  fingerprint }` of the business plugin installed then); a claim again of the same run keeps it, and is refused (409
  `PROCEDURE_UNAVAILABLE`) once the pin is not the installed version — a work is short, so no older version is kept on
  the shelf for it (the operator's stop already refuses through `active()`). The claim answers `procedureFile`; the app
  reads that file of the pinned version from the package it keeps (`procedures.ts`) and puts it after the fixed lines
  of the first message (it adds no tool and turns no outside text into instructions). Declared but not readable here
  → nothing starts, `PROCEDURE_NOT_HERE` (temporary). A kind without one: the fixed lines only. Not yet: a company's
  Skill in its place (owner decision 2026-12-03: the plugin's only, first). Tests: the integration test "its run is
  pinned to the plugin's procedure…", `tests/unit/plugin-works.test.ts` "a kind of work's procedure",
  `client/tests/outside-work-runs.test.ts` (mutation-checked).
- **Listed and claimed** (`GET /me/outside-work-turns`, `POST /outside-work-claims { workId, deviceId, conversationId }`):
  only a work **an event started** (a person's work is their consultation's), `open`, the caller its responsible member,
  on the current connection, its kind still declared, the member (person and AI) allowed its read; no run held now
  (lease live) or waiting (`retry_later` before its time, `waiting_*`), and none closed — anything else is left out of the
  list and the claim answers the work's own refusal (`WORK_NOT_FOUND` for anyone else's or a person's work,
  `WORK_NOT_OPEN`, `NOT_ALLOWED`) or the run core's (`RUN_CLAIMED`). In the claim's transaction the work must still be
  open and theirs, with no run of it ended before (`claimed`), else the claim rolls back. **PC closed**: the lease runs out, the work stays `open`, shown
  in the member's list, and is listed again for the next claim.
- **Every call of the run's token** (`routeRefusal`, whatever build calls): only `AI_TURN_BASE_ROUTES` and `POST
  /outside-works/:workId/read | write | context/:name` **of that very work**; everything else 403 `NOT_IN_STEP`. The calls' step gate
  (`callStepRefusal`, which refuses every run-bound AI call) is passed only when the service checked the actor's run is
  that work's own running run with its lease live (`ownRun` → `calls.read` / `act`'s `workRun`); any other run gets
  `NOT_IN_STEP`.
- **Renew**: refused (409 `WORK_NOT_OPEN`, the app stops its AI) once the work is no longer `open` / `drafted` or theirs
  (a person closed it). Run-level 「もう一度」 and reconcile: 404 `RUN_NOT_FOUND` (the work's reconcile and 「片付け」 are the
  work's).
- **The finish** (`finishing`, in its transaction): a run that ends (`done` or a person's state) with the work still
  `open` makes it `needs_person` (`AI_LEFT_IT` / `AI_RUN_STOPPED`) — never run again by itself; a draft left keeps it
  `drafted`; a temporary failure leaves it open and listed again after its wait.
- **The run's time** (`OUTSIDE_WORK_RUN_LIMIT_MS`, 15 minutes from the run's first claim, like a job's approved
  minutes; retries included): after it every call of the token is refused (`NOT_IN_STEP`), the renew answers 409
  `WORK_TIME_LIMIT` and a re-claim the same, and the work goes to a person (`needs_person` `TIME_LIMIT`, 「AI の時間（15分）が
  来たため止めました」) — also by the server clock for a run nobody renews (`routeEvents`' sweep). A finish with
  `TIME_LIMIT` (the app's stop) is that too. Never while its draft is being sent (a `pending` write settles the work). The app stops its AI a minute before, counted on the server's clock
  (`createdAt` read through the claim's `updatedAt`), and starts nothing with less left.
- **The draft's wait** (owner decision 2026-12-03, the safe side: the question stays in the outside's own inbox, a person
  writes it): an event-started work whose draft has not come `OUTSIDE_WORK_DRAFT_WAIT_MS` (30 minutes) after it was made
  goes to a person (`needs_person` `DRAFT_WAIT_OVER`, 「届いてから30分のうちに下書きができなかったため、人に回しました」) —
  whether no PC took it (closed) or its run is still going (the run's own 15 minutes still apply; whichever comes first).
  Checked by the clock's sweep (`routeEvents`, `lateEventWorks` without a pending write), by the claim (409
  `WORK_DRAFT_WAIT_OVER`) and by a new write (the same 409, nothing sent; a write already stored for the attempt settles
  as before). **Never while its draft is being sent** (`giveUp` and the run's `finishing` leave a `pending` write to settle
  the work); one left `pending` by a stopped server is, past the wait, looked up by its key by the sweep
  (`lateEventWorks` with a pending write, not in this process's in-flight set) — applied → drafted, anything else →
  `unknown-result` — and never sent again; only on the connection it was sent on (another one: not asked, the write
  `unknown` with `connection-changed`, the work `unknown-result`; the plugin not running: next tick). A person's own work has no wait. A run still holding it is stopped by its next
  renew (409 `WORK_NOT_OPEN`). Test: "a draft that does not come within 30 minutes…", "a draft left being sent by a
  stopped server, past the wait…" (mutation-checked).
- **Who sees it**: the list (`GET /outside-works?scope=mine`) as before; the app's Settings → 「定期の仕事」 shows 「外から届いた仕事」
  with the server's words and 「片付ける」 for a stopped one (`OutsideWorks.tsx`, lazy-loaded).
- Tests: `tests/integration/outside-works.test.ts` "the responsible member's PC runs an event's work" (listed only to the
  member, a person's work never; held once; the token's routes; another work refused through the step gate; a finish
  with nothing drafted → `needs_person`; a temporary failure listed again; a person's close refuses the renew and the
  read; a lease run out lists it again) — mutation-checked; permission matrix rows + `CROSS` (`xBody`).

## The outcome counts (`services/outside-work-counts.ts`, `GET /outside-work-counts?days=`, owners / admins)

How the event-started works made on each company day ended **as they stand now** (a later change moves an earlier
day's count; the page says so), per kind of work, for 1–31 days (default 14; else 400). Read only, `no-store`; a
member 403. Rows from `outsideWorks.outcomeFacts` (event works only, the newest `days × OUTSIDE_WORK_DAILY_CAP_MAX` of
each kind; whether a run was ever claimed by an `EXISTS` bound to the company and the work) → the one classifier
`shared/core/outside-work-outcomes.ts` `outsideWorkOutcome`: outcomes `done` / `to_person` / `stopped` / `waiting`
(the part later lanes may share) and **observed** reasons — `not_taken` (the wait passed with no run claimed),
`no_draft_in_time`, `run_ended_without_draft`, `refused` (an outside code), `result_unknown`, `handled_outside` (a
declared `stale.stop` code), `kept_moving`, and `no_reason` (no record of why — never counted as a refusal). A closed
work counts by the state it was closed from (`closed_from`, kept by 「片付け」 since 2026-12-03; an open one an owner /
admin closed: `to_person` / `no_reason`), so turning a plugin off or changing its declaration never changes how an old
work is counted; one closed before that falls back to the kind's declaration as known now, and to `no_reason` when the
plugin does not run. Never a person, a subject or a body in the answer. **Not under the small-group floor**
(owner decision 2026-12-03): each kind has one responsible member, but an owner / admin already sees every work with
its responsible member in 「外から届く知らせ」, so a count adds nothing about a person; the page says the numbers are for
changing the system (keeping the PC open, the procedure), never for judging a person. Tests:
`tests/unit/outside-work-outcomes.test.ts`, the integration test "the outcome counts" (mutation-checked), the permission
matrix row, `admin-contract.test.ts` (`OutsideCounts`), `admin/tests/outside.test.tsx`.

## The admin console (「外から届く知らせ」 split, 管理画面の整理 段3, owner decision D2 2026-12-04; owners / admins)

No page of its own any more: `/companies/:id/outside` redirects to 「業務」, which says where things went.
- **A connector's tab 「知らせ」** (`admin/src/components/outside/connector-intake.tsx`; the approved mock: 「受け取り方」 rows — each poll as the connector's way, the endpoint or 「要りません」 for one that only reads its list —, 「届いた知らせ」 as a table): its declared polls
  and how often, its endpoint (create one — offered only when `PluginPackageView.intake.webhook` is not false; an older
  server that does not say keeps the offer and its 409 says why —, the URL and the secret shown once — `SecretOnce`,
  gone when closed —, 「秘密を作り直す」 = the normal rotation, 「今すぐ秘密を無効にする」 = the emergency revocation,
  asked first, on / off), and its received events (type, state, time, the outside id; `?pluginId=`, narrowed again on
  the page, 「さらに前を見る」 by `nextBefore`). A failed read is said where the business's kind shows it (`poll-failed`).
- **A business's tab 「仕事」** (`business-works.tsx`; each kind a settings card of rows with its own 保存, 「この2週間の結末」, 「仕事の一覧」 as a table): each kind of work an event starts (its responsible
  member, the next ones, on / off, the day's cap, today's count and the waiting events, why it does not run —
  `RouteRow`), the two weeks' outcomes of its kinds (`OutcomeCounts pluginId`), and its works (label, subject id, status,
  time, responsible member; `?pluginId=`, narrowed again, paged). Shown when the business declares a kind with
  `startOn` or has a route.
Ids, states and times only, never a field's value or a body. Only shows and asks: every rule is the server's. Test:
`admin/tests/outside.test.tsx` (mutation-checked: the offer, each narrowing, the redirect); contract
`server/tests/integration/admin-contract.test.ts`.

## Routes (`routes/outside-works.ts`)

Session (`/api/companies/:companyId`): `POST /plugins/:pluginId/outside-works`, `GET /outside-works?scope=`,
`GET /outside-works/:workId`, `POST /outside-works/:workId/reconcile | close`, `GET /outside-work-routes`,
`PUT /plugins/:pluginId/works/:work/route`, `POST /plugins/:pluginId/polls/:poll/run`, `GET /me/outside-work-turns`,
`POST /outside-work-claims`. Record token
(`/api/records-ai/outside-works`): `POST /:workId/read` (`aiReads`), `POST /:workId/context/:name { id?, input?, cursor? }`
(`aiReads`, the work's own run only), `POST /:workId/write { input }` (`aiActs`).
Permission matrix rows + `CROSS` (another company's work or business plugin = one that does not exist).

## Tests

`tests/integration/outside-works.test.ts` against a fake service behind the practice redirect (each guard
mutation-checked: who starts, who acts, the read's pinned `{id}`, the pinned inputs, read first, the key and hash
stored, other inputs refused, the in-flight refusal (two at once), the 429 resend of the same inputs only, the lookup
of a lost answer and the stop, reconcile, one regeneration with a new key, the second stale → stopped, a stop code,
only an act is written, the connector's write sends the key and is not retried; the poll's owners/admins check, the
cursor kept over a limit and on an expired cursor, skipped and malformed entries counted; the clock: a due poll a few
pages a tick, not again before its `every`, a failure shown until a good run, the admin's run counted, two ticks at once
read once, nothing without a kind on; 途中から: an event that happened before it was turned on, came in later or while
it was off, never starts a work, also when a person turns it off and on while the routing waits — mutation-checked). Layered: `{id}` in the write's path is also
refused through its required `id` input (an unpinned id); the pinned inputs
are refused and also placed after what the caller gave; an attempt's version is fixed both by `setSeenVersion`'s
condition and by rebuilding from the stored write.
