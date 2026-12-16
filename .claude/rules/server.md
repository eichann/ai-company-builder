---
paths:
  - "server/src/**"
  - "server/tests/**"
  - "server/package.json"
  - "manual/**"
  - "manual-admin/**"
---

# Server (Hono API): layers, routes, accounts, departments, database

Push checking is in `push-check.md`, private folders in `private-folders.md`, read-only file
access in `company-files.md`. Full text and incidents: `docs/architecture/server.md`,
`server-layers.md` (internal).

## Layers (R5)

```
routes/    HTTP only: a guard (routes/guards.ts), parsed input, call a service, map the answer
  → services/   business rules; authorization through services/access.ts (shared/core roles)
    → ports/    interfaces (CompanyDataSource = company handles, repositories, RepoStore, CompanyLock, Clock/IdGenerator,
                AccountDirectory, SecretCipher, UpstreamClient, Transactions)
        ↑ adapters/   sqlite/* repositories, git-repo-store.ts, accounts.ts, system.ts,
                      company-files.ts, orphaned-scopes.ts (git + orphaned_scopes table),
                      private-folders.ts (scope repositories + their rows),
                      local-secret-cipher.ts, kek-file.ts, upstream-https.ts
src/composition.ts — the only module that imports adapters (with its lane parts composition/*.ts); routes take `services` from it
src/cli/           operator commands (generate-broker-kek.ts, rotate-broker-kek.ts, company-archive.ts, erase-content.ts; read-only: identity-domain-rejudge.ts, interface-usage.ts — records.md "Interface inventory"), each its own composition root
```

- `server/tests/unit/layering.test.ts` enforces the direction: ports import only ports (and
  shared/core types), services only ports / services / shared / pure lib, only the composition
  root imports adapters (and `db/index.ts`, but only the adapters in `DB_INDEX_ADAPTERS`, which its
  startup migrations run on the connection it migrates: `sqlite/permission-store` (scope seeding),
  `sqlite/record-contents` (the content-store move) and `sqlite/records` (the per-company record
  migrations); another one fails, and the `db/schema/*` modules import no adapter), no route runs SQL or
  imports `db` (git-http's push snapshot, private-folder lookups and orphan checks use
  `services.access` / `services.companyScopes` with the Member), and `lib/` does not import the database except the modules listed in
  `LIB_WITH_DATABASE` with their reason (only `lib/auth.ts`: Better Auth's own connection, next
  to every route's sign-in check). Storage goes in `adapters/*` behind a port; a module that only
  computes or runs git / files stays in `lib/` (`lib/push-rejections.ts` parses,
  `lib/client-activity.ts` reads headers and receive-pack results, `lib/private-folders.ts` keeps
  paths, archives and the pushes in flight).
- No new cycle between `src/` folders (same test, `KNOWN_FOLDER_CYCLES`; a folder is the first one
  under `src/`, a file directly in `src/` its own unit; value imports only). None is listed today:
  `adapters ⇄ db` went on 2026-12-12 (no adapter imports `db/index.ts`; an adapter takes its connection and
  makes its own ids and times), so a read-only command can use an adapter on its own connection. A new cycle fails; a listed one that disappeared fails until
  removed from the list. Between files there is no cycle at all (same test, "no import cycle
  between src/ files", no list): the last one, `services/record-engine.ts` →
  `record-engine/create.ts` → `plugin-operation-checks.ts`, was untangled on 2026-11-11 by moving
  the step gate's one answer (`NOT_IN_STEP` / `notInStep`) to the leaf `services/not-in-step.ts`.
  A new one fails: inject the function or move the shared piece to a module both may import.
- Client activity (`client_activity`): `services/client-activity.ts` records it (throttled,
  never throws) from `routes/client-activity-middleware.ts` (API) and git-http, and holds the
  active-members build check; table in `adapters/sqlite/client-activity.ts`.
- Repository ports are synchronous on purpose (better-sqlite3): a check followed by a write in
  one handler cannot interleave with another request. Keep check-then-write sequences inside one
  synchronous stretch or a `transactions.run(...)`. **A transaction body is synchronous**
  (`ports/transactions.ts`): `run` refuses an async body or one returning a Promise at compile time
  (`NotPromise<T>`: `() => void` alone would not), and the adapter throws on a thenable that got
  through `any` (rolled back; better-sqlite3 12 refuses one too). A wrapper that hands its callback to
  `run` types it `() => NotPromise<T>` (`permission-editor.ts`, `outbound-mail.ts`). What a service
  read **before an await** is stale in the transaction after it: read it again there and write with a
  compare-and-set (`records.writeState(row, expectedVersion)`, `jobs.resume(jobId, from, …)`, `plugins.changeInstall(pluginId, seen, …)`), except
  a stop, which always wins unconditionally (`jobs.md` "Resume checks again"). Race tests hold a real
  port with `tests/helpers/hold.ts` (`stopBefore` / `stopAfter`), never a hook in `src`. Test:
  `tests/unit/transactions.test.ts` (the type, with the compiler; the run-time refusal). A move to Postgres would turn these
  signatures into Promises at this one seam.
- Services return `Outcome<T>` (`services/outcome.ts`): a value or a refusal (`bad-request` /
  `forbidden` / `not-found` / `conflict` / `gone` / `unavailable`) carrying the exact API error
  body; `routes/respond.ts` maps it to the status code (`refusal`), and a route answers an outcome with its
  `answer` (`{ success: true, data }`, 200 / 201 / 202) or `answerNoStore` (200 with `Cache-Control: no-store`,
  set before the refusal too) — not a copy of its own. Keep each endpoint's check order
  (who → body → rules) when moving code, so the same request keeps the same status.
- Moving SQL into a repository: copy the statement unchanged (columns, `ORDER BY` tie-breaks,
  transaction boundaries). Statements are prepared per call, so building repositories before
  `initDatabase()` is safe.
- `AccountDirectory.bySessionToken` (`adapters/accounts.ts`) is the one place that reads Better
  Auth's session table directly (git over HTTP sends the token as the Basic-auth password).
- `SecretCipher` (`ports/secret-cipher.ts`): the key broker's envelope encryption (a data key
  per secret, wrapped by the KEK; `KeyWrapper` is where a KMS plugs in), bound to a context;
  `adapters/local-secret-cipher.ts` with the KEK file from `adapters/kek-file.ts`. Used only by
  `services/broker-vault.ts` (`key-broker.md`); no route reaches its `reveal`.
- Sign-in and role checks are tested by calling the routes: `tests/security/auth-guards.test.ts`
  finds every handler of every file in `src/routes` at run time and expects 401 without a
  session (public endpoints are listed there with their reason); the 403 checks live in
  `tests/integration/authorization.test.ts`. Do not add tests that search route source for the
  name of a check.
- The permission matrix (`tests/integration/permission-matrix.test.ts`) walks every route of
  `src/app.ts` and states the status code for owner, admin, member, department manager (inside
  and outside their department), a signed-in outsider and a signed-out caller; server
  operators (`OPERATOR_USER_IDS`) only on rows that name them (`operators`). A route missing
  from the matrix fails it: a new endpoint gets its row(s) in the same PR. Requests are chosen
  so an allowed caller passes the guard without changing state (invalid body → 400, missing
  target → 404 after the role check); keep it that way when adding rows. A changed row is a
  changed permission — say so in the PR.
- **Route paths keep Hono's RegExpRouter** (2026-11-09): a static segment next to a parameter at
  the same place (`/skill-shelf/requests` beside `/skill-shelf/:itemId`) makes it give up and fall
  back to TrieRouter, which does not match `/api/auth/**` — every sign-up and sign-in answered
  404. Give such endpoints their own segment (`/skill-shelf-requests`); the permission matrix's
  `/api/auth/**` rows and the Docker smoke test's sign-up fail when this happens.
- Cross-company axis (same file, `CROSS`): every route whose URL takes an object id (department,
  rule, scope, private folder incl. its git routes, member, sandbox override, emergency stop,
  key, relay service, token, invitation; the holding place's ticket and item, whose URL has no company) is called by this company's owner with ANOTHER
  company's object in this company's URL; the status and body must equal those for an id that
  exists nowhere, and every row of the other company (all tables with `company_id`) and its
  private folder's repository must be unchanged afterwards. A route with an object parameter
  and no `CROSS` row fails the test, unless it is in `NOT_OBJECT_IDS` with its reason (invitation
  link tokens, the relay, service names that set this company's own row). A new endpoint that
  takes an id gets its `CROSS` row in the same PR. An id named in the body can have a row too (`xBody`, `inBody`: run the
  same way, not counted as a URL id) — `POST /browser-skill-drafts`' recordings.

## Route guards (2026-11-02, required before the next release)

Every endpoint names, as its first handler, a guard from `src/routes/guards.ts`, so a forgotten
sign-in or membership check cannot be written:

```ts
route.get('/things', companyMember, (c) => things.list(c.var.member))          // session + member of :companyId
route.put('/things', companyMember, serviceBody, (c) => things.save(c.var.member, c.var.body))
route.post('/x', companyMember, body(XInput), (c) => …c.var.body…)            // zod; bad input → 400 fixed text
route.get('/', signedIn, (c) => …c.var.user…)                                   // session, no company
route.post('/hook', publicRoute('what proves the caller'), (c) => …)            // + PUBLIC_ENDPOINTS
```

Also: `companyAdmin(error)` (owner/admin only; members and non-members alike get 403 `{ error }` —
the endpoints that always answered so: invitations, adding / removing members),
`companyMemberNotFound(body)` (the endpoint's own 404 body for a non-member: `/api/git`),
`signedInOr(error)` (the endpoint's own 401 text), `signedInElse(refuse)` (the endpoint's own refusal without a session: the manual's 401 or sign-in redirect), `fullAccessSomewhereElse(signedOut, refuse)` (a session of an owner / admin of any company, checked per request through `services.access.hasFullAccessSomewhere`; the administrator guide), `aiReads` / `aiActs` (a record token on
/api/records-ai, `c.var.holder`; records.md), `ownCredential(reason)` (git-http's Basic auth, the
key broker's relay token; still 401 without it). Company routes always name the company
`:companyId` (companies.ts too). Where a role check must answer before the body (403 before 400),
take `serviceBody` and parse it with a zod schema in the handler after that check.

- `companyMember`: 401 `{ error: 'Unauthorized' }` without a session; 404 `Company not found or
  access denied` for a non-member (same as a company that does not exist). The handler uses
  `c.var.member` (company, user, role from the server) and never reads `companyId` from the URL.
  Role checks stay in the services (their 403 texts are part of the API).
- `body(schema, error?)` / `query(schema, error?)` (zod): the 400 answer is a fixed text, never
  the request's values or zod's message. They run before the handler, so use them only where the
  endpoint answered 400 before any role check; a service that checks the role first and then its
  own `unknown` input gets `serviceBody` (null when not JSON), keeping who → body → rules.
- Enforcement: `tests/security/auth-guards.test.ts` fails for an endpoint whose first handler is
  not a guard, and for `publicRoute` outside `PUBLIC_ENDPOINTS`; `eslint.config.mjs` forbids
  `getUserFromRequest`, `c.req.json()` and `c.req.param('companyId')` in `src/routes`
  (`guards.ts` and the app-wide `client-activity-middleware.ts` excepted) — errors, no
  exceptions list (every route was moved by 2026-11-02).
- **The answer gate** (2026-12-14, `guards.ts` `answerGate`): every guard but `publicRoute` and `ownCredential` asks
  the caller's standing again after its handler — the session read fresh, still a member, the role not taken down
  (`roleLowered`, `services/access.ts`), for `fullAccessSomewhereElse` still owner / admin somewhere, for a record
  token `holderAgain` — and, when it was lost while the handler awaited something, answers the guard's own refusal
  (401; the non-member's 404; 403 with the guard's text for a role taken down) instead of whatever the handler
  answered, a refusal naming a file (a 409) included, with none of the handler's headers; the handler's own 401 / 403 /
  404 leaves as it is (already a refusal, and the more specific one). A write the handler already did
  stays done: writes after an await ask their own kind's re-check (`answer-after-await-inventory.test.ts`). An event
  stream is cut at the first chunk after membership or role is lost (no session re-read per chunk). A request that
  changes its caller's own membership or role (leaving, stepping down) marks it (`changedOwnStanding`), so only the
  session is asked. `ownCredential` endpoints (git over HTTP, the key broker's relay, browser reports) are listed in
  `auth-guards.test.ts` `OWN_CREDENTIAL_NOT_GATED` with why. Tests: `answer-gate.test.ts`, `auth-guards.test.ts`
  (every endpoint's guard gated or listed; every gated guard calls the gate after `next()`).
  Before the handler, a guard-side await (the body read) is followed by `standingAfterAwait`: the same re-read (the
  session fresh too), `c.var.member` / `c.var.holder` replaced, and the gate compares against that role from then on.
- `guard-tags.ts` holds the guard registry and `publicRoute` without the session or composition
  imports, so a public route factory (`slack.ts`) stays light.

## Lane markers (parallel lanes A connectors, B inbox, C plugins)

Three lanes add server code in parallel; these spots are where they would collide, so each has
markers `// lane A ▼` … `// lane C ▲` (the ▲ lines keep the blocks apart for git):

- `src/composition/{connectors,inbox,plugins}.ts` — each lane wires its services in its own file;
  `createServices` calls each once on its own line (between the markers) and spreads the result
  into `services`. These files may import adapters like `composition.ts` (layering test).
- `src/app.ts` (route imports and `app.route` lines), `src/db/index.ts` (imports, `SCHEMA`,
  migration calls), `ports/company-data.ts` and `adapters/sqlite/company-data.ts` (imports and
  handle fields), `tests/unit/company-scoped-sql.test.ts` (`HANDLE_TABLES`, `HANDLE_FACTORIES`),
  `tests/integration/permission-matrix.test.ts` (`MATRIX`, `CROSS`, `NOT_OBJECT_IDS`).

A lane adds lines only right under its own `▼`, never moves or removes a marker, and keeps its
tables in its own `db/schema/<lane file>.ts` (idempotent migrations, no numbers).

Feature parts of the root, outside the lanes, each called once from `createServices` at the
place its services were built before (the order of construction stays the root's; what is
built later is passed in as a closure, called only after construction):
`composition/google.ts` (`wireGoogle`: the Google client, member OAuth, the connector, the
relay, Drive, a job's `deliveryPlaces`), `composition/meetings.ts` (`wireMeetings`: minutes,
the meeting link of approvals, 「今日の予定」), `composition/outbound-mail.ts`
(`wireOutboundMail`), `composition/jobs.ts` (`wireJobs`: the Skill shelf and job definitions;
`wireJobRetry`; `wireJobOccurrences`: occurrences and the runner). `composition/shared.ts`
types the `shared` deps they take.

## Company handle (「会社つきの手形」, multi-tenant foundation 案 A, 2026-10-31)

One SQLite database holds every company; cross-company access is made impossible by
construction, not by remembering a check (owner plan 0.13–0.14).

- A company's own rows are reached through its **handle**: `CompanyDataSource.forCompany(companyId)`
  (`ports/company-data.ts`, `adapters/sqlite/company-data.ts`) returns repositories whose
  methods take **no company parameter** and whose every statement is limited to that company, so
  another company's object id finds, changes and deletes nothing. Behind it: `departments`,
  `invitations`, `scopes` (permission scopes, rules, department managers:
  `adapters/sqlite/scopes.ts` over `permission-store.ts`), `privateFolders`
  (`adapters/private-folders.ts`), `orphanedScopes` (`adapters/orphaned-scopes.ts`) and `records`
  (the company map of the light ontology, `adapters/sqlite/records.ts`, `records.md`) and
  `plugins` (connector plugins' installs, mapping versions, history, `adapters/sqlite/plugins.ts`,
  `plugins.md`; triggers keep a mapping under its own company's install and an install's key a
  company key of the same company) and `connectors` (the Google connection: OAuth client,
  members' grants, pending starts, history, `adapters/sqlite/connectors.ts`, `google-connector.md`)
  and `outbound` (mail drafts, their recipients per version, typed addresses, send attempts,
  `adapters/sqlite/outbound-mail.ts`, `outbound-mail.md`) and `tasks` (the task settings and
  department membership 所属する部署, `adapters/sqlite/task-settings.ts`, `tasks.md`) and `aiRuns`
  (execution runs of 「AI の番」 and their operations by idempotency key, `adapters/sqlite/ai-runs.ts`,
  `records.md` "Execution runs") and `jobs` (scheduled jobs: definitions, append-only versions,
  occurrences, the stop switch; `adapters/sqlite/jobs.ts`, `jobs.md`) and `securityAlerts` (「気になる動き」: alerts, their Slack setting,
  members' hourly download counts, the rules' read-only queries; `security-alerts.md`) and
  `skillShelf` (the Skill shelf of a company without the shared folder: items, versions, history, requests to publish;
  `plugins.md` "The Skill shelf") and `holding` / `holdingItems` (holding tickets, and what members handed over with
  them: items and their files; `adapters/sqlite/holding.ts`, `private-folders.md` "Access removed", "Holding: the member's upload") and
  `webhooks` (webhook endpoints and the events they took: `adapters/sqlite/webhooks.ts`, `webhooks.md`).
  Every company table has `company_id`, and handle statements filter by it directly. New tables
  (stage 4: types, company map, state engine…) are created behind the handle from the start,
  with `company_id`.
- `scope_rules` / `department_managers` got `company_id` later (2026-10-31,
  `db/schema/permissions.ts` `migrateRuleAndManagerCompanies`, every startup, idempotent): added nullable
  (additive: an older build still inserts without it) + index; rows still without it get the
  company of their scope / department, rows whose parent is gone are removed (they belong to no
  company; counts are logged, nothing named). Triggers keep it non-null and correct: an INSERT
  naming a company other than the parent's is refused (`… must be the company of its scope /
  department`), one leaving it out gets the parent's (older builds), no UPDATE may clear it or
  move a row under another company's parent. So adding a rule or manager under another
  company's scope / department through a handle throws. Startup repair of managers whose
  department is gone now runs per company (`syncCompanyScopes`). Test:
  `tests/unit/rule-manager-company-migration.test.ts` on `tests/fixtures/app-schema-before-rule-companies.sql`
  (the schema before, frozen): per-company counts equal before and after.
- The rule subject `department` (2026-11-06, `migrateDepartmentRuleSubject`, after the above):
  `scope_rules`' CHECK listed only everyone / role / user, which SQLite cannot alter, so the
  table is rebuilt once (rows with their rowid, ids and company kept; indexes and the company
  triggers made again) and triggers `scope_rules_department_insert|update` keep a department
  rule naming a department of its own company. An older build keeps working on the database
  (it never writes such a rule; its push checker refuses a snapshot holding one: `[HOOK_ERROR]`,
  never a wrong allow). Test: `tests/unit/department-rule-subject-migration.test.ts`.
- The company id given to `forCompany` comes from the server: `member.companyId` (the membership
  `services/access.ts` looked up for the signed-in account), a company the service just created,
  a key-broker token row, or a job looping over the companies registry — never a value taken
  from a request as is. Only services get the source (`composition.ts` passes it in `shared`,
  never in the `services` routes see); git-http passes a Member to `services.companyScopes`.
  Handle repositories are built only by `company-data.ts`.
- The control plane outside handles: the companies registry, memberships, accounts, and lookups
  that find the company — a browser execution by its secret's hash (`BrowserExecutionLookup`, the
  report: `agent-browser.md`; an opened line's write execution likewise, `BrowserLineExecutionLookup`), an invitation by token (`InvitationTokenLookup`:
  `findByToken`, `claimForSignup`, which returns the company; everything after uses that
  company's handle) and a key-broker token by hash. A member's holding tickets are found by their own user id across companies
  (`HoldingTicketLookup`: a person who left the company has no membership to find it by; `private-folders.md` "Holding:
  the member's upload"). A Google Picker pick ticket is found the same way, by its
  sha256 (`sqlitePickTicketDirectory`, `google-drive.md`). A webhook delivery's company is found by its endpoint id
  (`WebhookEndpointDirectory`, `webhooks.md`: the id is 256 random bits; everything after goes through that company's handle). The OAuth `state` names its company and is
  looked up only inside it by the sha256 of the whole value (`member-oauth.md`).
- Do not add a repository method that reads or writes a company's rows without its company
  (`findById(id)`, `delete(id)`…); "the service checked first" is the old pattern this replaces.
- `tests/unit/company-scoped-sql.test.ts` reads every SQL string in `server/src` and fails when a
  statement touches a company-owned table without a bound company (`company_id = ?` /
  `company_id IN (…)`, also in a subquery; a join such as `i.company_id = c.id` does not count;
  an INSERT names `company_id`), unless listed in `UNSCOPED` with a lasting reason: invitation /
  broker token lookups that find the company (and a member's holding tickets by their own user id), the operator's KEK re-wrap, retention's list of
  companies, server-wide cleanup of expired broker tokens and old usage counters, the startup
  backfill of rows from before `company_id` (only `company_id IS NULL` rows), WHERE built by a
  helper starting with `company_id = ?`. The list only shrinks. It also checks that every table
  outside `CONTROL_PLANE_TABLES` (`companies`, `memberships`, unused `ssh_keys`) has a
  `company_id` column, that a handle table is written only
  by its handle modules (`HANDLE_TABLES`), and that handle repository factories are used only by
  the source, in src and tests. Isolation per handle (A cannot read or write B's departments,
  invitations, scopes, rules, managers, private folders): `tests/unit/company-data.test.ts`.
- Later moves — a database per company (B) or PostgreSQL with row-level security (C) — change
  only where `forCompany` opens its connection.

## Route map (mounted in `server/src/app.ts`; `index.ts` starts it)

```
GET  /api/config                                  setup state (no auth)
*    /api/auth/**                                 Better Auth; sign-up after the first user
                                                  needs X-Invitation-Token
/api/me                       GET                 me.ts (no PATCH: it never saved)
/api/me/holding               GET /tickets, POST /tickets/:ticketId/items, PUT /items/:itemId/blobs/:sha256,
                              POST /items/:itemId/finish — signed in, no membership: a member hands over
                              what their PC never sent with their own holding ticket
                              (private-folders.md "Holding: the member's upload")   private-holding.ts
/api/companies                GET /, GET /:companyId, POST /, PATCH /:companyId,
                              GET /:companyId/members, POST /:companyId/members,
                              PUT /:companyId/members/:userId/role, DELETE /:companyId/members/:userId,
                              GET /:companyId/client-activity                companies.ts
/api/companies/:companyId/departments
                              GET /, GET /:id, POST /, PUT /:id, DELETE /:id, GET /:id/stats,
                              POST /reorder, POST /sync, GET|PUT /:id/managers,
                              GET|PUT /:id/members (所属する部署: tasks.md)     departments.ts
/api/companies/:companyId/folder-sizes  GET ?path=&measure=                  folder-sizes.ts
/api/companies/:companyId/files         GET /tree, /content, /search          company-files.ts
/api/companies/:companyId     GET /overview, /permissions, /me/capabilities (+ canViewAgentEvents), /me/write-access
                                                                             permissions.ts
                              PUT /permissions/scopes/by-path, POST /permissions/rules,
                              PATCH|DELETE /permissions/rules/:ruleId,
                              DELETE /permissions/scopes/:scopeId/rules,
                              POST /permissions/scopes/:scopeId/move,
                              GET /permissions/effective, /permissions/folders,
                              GET /push-rejections                            permission-rules.ts
                              GET|PUT /skill-editors, PUT /skill-editors/everyone (owner/admin)
                                                                             skill-editors.ts
                              GET|POST /skill-shelf, GET /skill-shelf/:itemId/versions(/:version),
                              POST /skill-shelf/:itemId/restore | unpublish, GET /me/skill-shelf,
                              DELETE /skill-shelf/:itemId(/versions/:version) (owner/admin),
                              GET|POST /skill-shelf-requests, GET /skill-shelf-requests/:requestId/files,
                              POST /skill-shelf-requests/:requestId/publish | decline (公開のお願い)
                                                                             skill-shelf.ts
                                                                (会社の Skill, no shared folder only: plugins.md "The Skill shelf")
                              GET|POST /skill-asks, GET /skill-asks/:approvalId/files,
                              GET /skill-asks/:approvalId/may-place, POST /skill-asks/:approvalId/approve | placed
                              (管理する人に頼む, shared folder only: approvals.md)   skill-asks.ts
                              /private-folders…, /me/private-folders, /me/scopes,
                              POST /paths/check                               private-folders.ts
                              GET /holding, GET /holding/:itemId, GET /holding/:itemId/files/:idx,
                              POST /holding/:itemId/take | discard (the folder's managers decide what a
                              member handed over: private-folders.md "Holding: review")   holding-review.ts
                              POST|GET /agent-events, /agent-events/summary,
                              GET|PUT /agent-events/settings (+ /retention-preview),
                              GET /agent-events/viewers                       agent-events.ts
                                                                (AI action log: agent-events.md)
                              GET|PUT /agent-sandbox, PUT /agent-sandbox/overrides/:userId,
                              GET /me/agent-policy                            agent-sandbox.ts
                                                                (「AI の囲い」: agent-sandbox.md)
                              GET|PUT /agent-browser, PUT /agent-browser/overrides/:userId,
                              PUT /agent-browser/site-parts (a domain's 詳しい設定)
                                                                             agent-browser.ts
                                                                (「ブラウザ操作」: agent-browser.md)
                              POST /browser-plans, GET /browser-plans-open, GET /browser-plans/:planId,
                              POST /browser-plans/:planId/approve | cancel | claim,
                              POST /browser-executions/:executionId/send-permit | confirm,
                              GET /browser-executions-waiting, GET /browser-type-grants,
                              PUT /browser-type-grants/:userId (owner/admin)  browser-plans.ts
                                                                (plans: agent-browser.md "Plans, executions, permits and locks")
                              POST /browser-line-plans, GET /browser-line-plans/:planId,
                              POST /browser-line-plans/:planId/result | approve | cancel | claim,
                              POST /browser-line-executions/:executionId/permit | confirm,
                              GET|PUT /browser-line-grants(/:userId) (owner/admin; replaced: GET empty, PUT 410),
                              GET|PUT /browser-site-grants(/:userId) (owner/admin: who may use which registered
                              site — 使わない / 見るだけ / 変えてよい; agent-browser.md "Who may use a site"),
                              POST /browser-shape-notices, GET /browser-shape-notices (owner/admin),
                              GET /browser-lines-mine                         browser-lines.ts
                                                                (opened lines: agent-browser.md "Plans of opened lines on the server")
                              POST /browser-devices, GET|DELETE /browser-devices-me (+ the PC's key header),
                              GET /browser-devices, POST /browser-devices/:deviceId/enable | revoke (owner/admin)
                                                                             browser-devices.ts
                                                                (this PC: agent-browser.md "This PC's registration")
                              POST /browser-runs (+ the PC's key header), POST /browser-runs/:runId/continue (+ the key) | finish,
                              GET /browser-runs (own; owner/admin everyone's)  browser-runs.ts
                                                                (the operator's runs: agent-browser.md "The operator's window tools")
                              POST /browser-recordings (+ the PC's key header), GET /browser-recordings,
                              GET|DELETE /browser-recordings/:recordingId (the sender or owner/admin)
                                                                             browser-recordings.ts
                                                                (記録: agent-browser.md "Recording")
                              GET|POST /browser-skill-drafts, GET|PUT|DELETE /browser-skill-drafts/:draftId (the author's
                              own only: owners / admins read no one else's)  browser-skill-drafts.ts
                                                                (下書き: agent-browser.md "A Skill's draft from a recording")
                              GET|POST /browser-skill-approvals, POST /browser-skill-approvals/revoke (owner/admin)
                                                                             browser-skills.ts
                                                                (Skill の承認: agent-browser.md "A Skill's browser declaration and its approval")
                              POST /browser-frame-runs, GET /browser-frame-runs/:runId,
                              POST /browser-frame-runs/:runId/approve | promise | promise-add | permit | report | end
                              (the run's member; + the PC's key header on start / approve / promise / permit)   browser-frames.ts
                                                                (枠の中の書き込み: agent-browser.md "Writes within frames")
                              GET|PUT /second-opinion                         second-opinion.ts
                                                                (もう一方の AI に聞く: chat-and-agents.md)
                              GET|PUT /mail-visibility (owner/admin)           mail-visibility.ts
                                                                (送ったメールを見られる人: outbound-mail.md)
                              GET /security-alerts, PUT /security-alerts/settings (owner/admin)
                                                                             security-alerts.ts
                                                                (気になる動き: security-alerts.md)
                              GET|PUT /task-settings, GET|PUT /me/work-switches,
                              GET|PUT /features (「使う機能」: records.md), PUT /record-use (one kind's
                              feature + 最初の値 together: tasks.md), GET|PUT /record-switch-defaults,
                              GET /department-memberships, PUT …/:userId (所属: tasks.md),
                              PUT /without-department-ok (「このままでよい」 from 「部署」)    task-settings.ts
                              GET /home, PUT /home/holidays-checked,
                              PUT /home/without-department                    admin-home.ts
                                                                (管理画面のホーム: "Admin home" below)
                              POST /viewers (見られる人), POST /viewers/can-open (which members could open a
                              file the caller reads: 「人に見てもらう」, records.md "Who can see it")  viewers.ts
                                                                (やることの一覧の設定: tasks.md)
                              GET|POST /agent-stops, DELETE /agent-stops/:stopId,
                              GET /me/events (SSE push channel)               agent-stops.ts
                                                                (緊急停止: agent-stop.md)
                              GET|POST /absences, DELETE /absences/:absenceId
                                                                (代わりの人: records.md)   absences.ts
                              GET /broker, POST /broker/keys,
                              PUT /broker/keys/:keyId/secret, PATCH|DELETE /broker/keys/:keyId,
                              PUT /broker/services/:service (+ /own-keys, /read-only, /default-key),
                              PUT|DELETE /broker/relay-services/:service,
                              PUT /broker/settings, POST /broker/stop-all,
                              POST /me/broker-tokens, DELETE /me/broker-tokens/:tokenId,
                              GET /me/broker-keys, PUT|DELETE /me/broker-keys/:service
                                                                              key-broker.ts
                                                                (「API キー」: key-broker.md)
                              GET /me/notifications, POST /me/notifications/read,
                              GET|PUT /me/notifications/settings,
                              POST /nudges (a colleague's nudge, session only)  notifications.ts
                                                                (知らせ: notifications.md)
                              GET /me/insights (writes nothing), POST /me/insights-review,
                              POST /me/insights/:key/snooze | dismiss | checked | acted,
                              POST /me/insights-mute (session only, the member's own),
                              GET /insight-counts (owner/admin: per-kind day totals, days and kinds
                              with 5 members or more only, each figure)       insights.ts
                              POST /me/tomari-counts (session only, the member's own finished day),
                              GET /tomari-counts (owner/admin: per-metric day totals, each figure from
                              5 members, only days no report can change)      tomari.ts
                                                                (とまりの数: notifications.md "とまりの数")
                                                                (気づき: notifications.md "気づき")
                              GET /me/decide, GET /me/decide/ai-done (session only, the member's own; write nothing)   decide.ts
                                                                (決めること: decide-list.md)
                              GET|PUT /records/settings, GET /records/problems,
                              POST /records/reindex, GET /records/types,
                              POST /records/query, GET /records/item/:recordId,
                              GET /records/my-turn, POST /records/item,
                              POST /records/item/:recordId/actions/:action,
                              POST /records/item/:recordId/file-links (+ /remove),
                              POST /records/item/:recordId/members (+ /remove), GET …/members/choices,
                              POST …/undo, GET …/history, GET …/versions/:version,
                              POST /me/record-tokens, DELETE /me/record-tokens/:tokenId   records.ts
                              GET /ai-runs, POST /ai-run-claims, GET /ai-runs/:runId,
                              POST /ai-runs/:runId/renew | finish | retry,
                              POST /ai-runs/:runId/operations/:key/reconcile   ai-runs.ts
                                                                (実行の管理, S10b: records.md "Execution runs")
                              GET|POST /jobs, GET|PUT /jobs/:jobId, POST /jobs/:jobId/approve | pause | resume,
                              POST /me/jobs/:jobId/accept, PUT /jobs-stop,
                              GET /jobs/:jobId/occurrences, GET /me/job-turns, POST /job-run-claims,
                              POST /jobs/:jobId/occurrences/:occurrenceId/retry | …/operations/:key/reconcile   jobs.ts
                                                                (定期の仕事: jobs.md)
                              GET /me/job-set-watch-skills, POST /me/job-candidates (a set watch from the app),
                              GET /me/job-candidates/:candidateId, POST …/submit | discard | revise, GET /me/job-proposals,
                              POST /me/job-proposals/:proposalId/withdraw, GET /job-proposals,
                              POST /job-proposals/:proposalId/return                  job-proposals.ts
                                                                (社員の案: jobs.md "Member proposals")
                              GET /plugins, GET|PUT /plugins/:pluginId, PUT …/enabled,
                              PUT …/mapping, POST …/mapping/restore, POST …/mapping/check, POST …/import,
                              POST …/connection/renew,
                              POST …/records/:recordId/operations/:operation,
                              GET …/operations/:operationId (+ POST /undo, /reconcile),
                              GET /plugin-trust (any member: own company's signed lists,
                              plugin-trust.md "P2")                                       plugins.ts
                                                                (つなぎ先のプラグイン: plugins.md)
                              GET /google, PUT /google/client, PUT /google/enabled,
                              DELETE /google/grants/:userId,
                              GET|DELETE /me/google, POST /me/google/connect    google.ts
                                                                (Google: google-connector.md)
                              POST|GET|DELETE /me/google/drive/pick-tickets(/:ticketId), GET /me/google/drive/files,
                              POST /me/google/drive/overwrite-confirmations/:confirmationId, GET|DELETE
                              /me/google/drive/trusted-folders(/:folderId), GET /me/google/drive/view/:fileId (session
                              only: one range of a video the member picked to view, streamed from Drive with its own
                              caps; google-drive.md "Streaming a picked video")       google-drive.ts
                                                                (Drive: google-drive.md)
                              POST /outbound-recipients, POST /outbound,
                              GET|PUT /outbound/:messageId, GET|POST …/recipients,
                              POST …/attachments, GET|DELETE …/attachments/:sha256,
                              POST …/send, POST …/resolve, POST …/discard  outbound-mail.ts
                                                                (送るもの: outbound-mail.md)
/api/webhooks                 POST /:endpointId — public: an outside service's event, Standard Webhooks with its endpoint's
                              secret (webhooks.md)                       webhooks.ts
/api/companies/:companyId     POST /plugins/:pluginId/outside-works, GET /outside-works(?scope=)(/:workId), POST /outside-works/:workId/reconcile | close,
                              GET /outside-work-routes, PUT /plugins/:pluginId/works/:work/route (owner/admin),
                              POST /plugins/:pluginId/polls/:poll/run (owner/admin)      outside-works.ts
/api/records-ai/outside-works POST /:workId/read, POST /:workId/write — the responsible member's AI   outside-works.ts
/api/companies/:companyId     GET|POST /webhook-endpoints, POST /webhook-endpoints/:endpointId/secret | revoke,
                              PUT /webhook-endpoints/:endpointId/enabled (owner/admin)   webhooks.ts
/api/oauth                    GET /google/callback — public: Google sends the browser back;
                              the state finds the company (google-connector.md)  oauth.ts
                              GET|PUT /google/minutes-folder, POST /me/minutes/check,
                              GET|PUT /me/minutes/auto-read (the member's own),
                              GET /me/minutes/item/:recordId/text,
                              POST /me/minutes/item/:recordId/bundle             minutes.ts
                                                                (議事録の取り込み: minutes.md)
                              GET /me/calendar/today, GET /me/calendar/upcoming?days=  calendar.ts
                                                                (今日の予定・the next days: calendar.md)
/api/records-ai/calendar      GET /busy?from=&to= — the member's AI: when the token's member is taken, times only
                              (calendar.md "Free slots for the AI")              calendar.ts
/api/records-ai               GET /types, /my-turn, /item/:recordId(/history), POST /query,
                              POST /item, POST /item/:recordId/actions/:action,
                              POST /item/:recordId/file-links (+ /remove),
                              GET /minutes/:recordId/text, POST /minutes/:recordId/bundle,
                              POST /plugins/:pluginId/records/:recordId/operations/:operation,
                              GET /plugins/:pluginId/operations/:operationId,
                              POST /outbound-recipients, POST /outbound, GET|PUT /outbound/:messageId,
                              GET /job-proposals-ai/places, POST /job-proposals-ai/candidates (a member's AI's
                              candidate of a time job; job-proposals.ts, jobs.md "Member proposals"),
                              POST /outbound/:messageId/attachments, DELETE …/attachments/:sha256
                              (drafts only: no send, no download) — the AI's
                              routes (record token instead of a session; records.md) records-ai.ts
                                                                (company map: records.md)
/api                          POST /browser-executions/report — a browser execution's report; its
                              secret (header) instead of a session            browser-plans.ts
                              POST /browser-line-executions/report — a write of an opened line, the same
                              way                                             browser-lines.ts
/api/broker                   GET|POST|PUT|PATCH|DELETE /:service/* — the key broker's relay
                              (token instead of a session; key-broker.md)      broker-relay.ts
/api/git                      GET /repos/:companyId → { companyId, httpsUrl }  git.ts
/api/git-http                 smart HTTP for /<companyId>.git and
                              /<companyId>/scopes/<scopeId>.git               git-http.ts
/api/companies/:companyId     GET /approvals, GET /approvals/:approvalId,
                              POST /approvals/:approvalId/approve | send-back | withdraw
                              (session only; approvals.md)                    approvals.ts
/manual                       GET /manual (→ /manual/index.html), GET /manual/* — the user manual, any
                              signed-in account ("The user manual" below)      manual.ts
/manual-admin                 GET /manual-admin (→ /manual-admin/index.html), GET /manual-admin/* — the
                              administrator guide, owners / admins of any company; others 404
                              ("The administrator guide" below)                manual.ts
/api                          GET|POST /companies/:companyId/invitations,
                              DELETE …/invitations/:id, GET /invitations/:token,
                              POST /invitations/:token/accept                 invitations.ts
```

`/api/git` has only the repo URL (members of that company; others 404) — no server path, no
legacy `sshUrl`. Repository administration is not an API: creating a company creates its
repository, and startup configures every repository and hook. The SSH-key and `/api/sync` routes
were removed in R1 (the `ssh_keys` table is still created by `db/schema/company.ts` but nothing uses it).
The admin console's calls are pinned by `server/tests/integration/admin-contract.test.ts`
(`shared-core.md`).

## Sign-in (Better Auth, `lib/auth.ts` + `lib/auth-settings.ts`)

- **Base URL = `PUBLIC_URL`'s origin**, never a request's Host header. Production
  (`NODE_ENV=production`) refuses to start without a valid http(s) `PUBLIC_URL`, like a missing
  `AUTH_SECRET`; outside production it may be unset (then taken from each request, as before).
- **Trusted origins** (Better Auth and the API's CORS, one list): `PUBLIC_URL` and `app://`
  (what every released desktop app sends on sign-in / sign-up / sign-out, from the main
  process); the dev servers (`localhost:5173`, `localhost:3100`) and the compose names
  (`api:3001`, `admin:3100`) only outside production. The admin console reaches the API on
  `PUBLIC_URL` (Caddy: `/api/*` → api); its own `/api/*` proxy passes the browser's Origin through.
  A new origin needs a reason a released app or the admin actually sends it.
- The origin check is stated on (`disableOriginCheck: false`), so it also runs under
  `NODE_ENV=test`. Sign-in attempts are rate-limited in production per client address (memory
  storage): `SIGN_IN_RATE_LIMIT`, 10 a minute. The address is the server's own answer, never a header as
  the client sent it (audit #10): the `/api/auth/**` route hands Better Auth `withClientAddress`
  (`lib/address-limit.ts`: the socket's peer, or — only when the peer is in `TRUSTED_PROXIES` — the
  right-most `X-Forwarded-For` hop that is not a trusted proxy, in `x-acb-client-address`; any value
  sent in it is dropped), and Better Auth reads only that header (`advanced.ipAddress.ipAddressHeaders`).
  Before, Better Auth read `X-Forwarded-For` itself: a client reaching the api without Caddy named a
  fresh address per attempt, and a chain of two hops (an edge in front of Caddy) put every person in
  one bucket (ten wrong passwords locked everyone out). Test: `tests/security/sign-in-address.test.ts`
  (mutation-checked).
  Cookies in production: `__Secure-`, Secure, HttpOnly, SameSite=Lax.
- **Requests from another page** (audit 2026-12-05 中2): SameSite=Lax still sends the cookie with a
  form post from another subdomain of the same site, and a `text/plain` form body reaches a route as
  JSON. So every `/api/*` request that may change something (not GET / HEAD / OPTIONS), carries a
  cookie and has an `Origin` outside the trusted list above (`null` included) is answered 403
  `{ code: 'CROSS_SITE_REFUSED' }` before any route (`crossSiteRefused` in `lib/auth-settings.ts`,
  the middleware in `app.ts`). No cookie (the relay's token, webhooks' signatures) or no `Origin`
  (the app's main process, git, Slack) passes as before. Test: `tests/security/cross-site.test.ts`
  (mutation-checked).
- **The admin console's own pages** send `X-Frame-Options: DENY`, CSP `frame-ancestors 'none'`,
  `nosniff` and `Referrer-Policy: same-origin` (`admin/next.config.ts` `headers()`; not on `/api`
  and the manuals, which the api answers with its own): no page elsewhere can lay the console over
  its buttons (audit 中3). Test: `admin/tests/page-headers.test.ts` (Next.js's own source matcher).
  HSTS is the reverse proxy's: the self-hosting Caddyfile sets it.
- `tests/security/auth-origins.test.ts` (the production list, the start refusal, a dev origin
  refused by the real instance, the base URL, the per-address limit).

## Accounts and roles

- Only owners grant owner/admin: `PUT /companies/:companyId/members/:userId/role`,
  `POST /companies/:companyId/members` with role owner/admin, and admin invitations are owner-only (an
  admin adding a second account of their own as owner could take the company over).
- Nobody is put into a company without agreeing (2026-10-31): people join by accepting an
  invitation (existing accounts of other companies too). `POST …/members` adds only an account
  that once accepted an invitation to this company (`invitations.used_by`, e.g. a removed member
  coming back); any other id — unknown or existing — gets the same 403 `INVITATION_REQUIRED`, so
  the answer never tells whether an account exists. `tests/integration/account-security.test.ts`.
- Creating a company (`POST /api/companies`) follows `COMPANY_CREATION_POLICY`
  (`services/company-creation-policy.ts`; `operator`, the default and only implemented mode;
  `approved` / `self_serve` are named for later and refused at startup). Under `operator`: the
  accounts in `OPERATOR_USER_IDS` (user ids, not emails: invitation sign-ups do not verify an
  address), plus the first account of a fresh server while no company exists; anyone else 403
  `COMPANY_CREATION_RESTRICTED` (Japanese `error`: released apps show it as is). Checked before
  the body. `tests/integration/company-creation.test.ts`, `tests/unit/company-creation-policy.test.ts`.
  `GET /api/me` answers the same check as `canCreateCompany` (`mayCreate(user.id).ok`, this
  account only; nothing about who the operators are), and the admin console and desktop app show
  「会社を作成」 only when it is not `false` (absent from an older server: shown, still refused;
  owner decision 2026-11-02). A non-operator with no company is told to open their invitation
  link. Same test file; `admin/tests/company-creation.test.tsx`, `client/tests/ui/company-selector.spec.ts`.
- Company slugs are unique across the server, so a new one never depends on whether another
  company has a slug (2026-10-31; before, `abe` taken → `abe-2` told the creator so): always the
  sanitized requested slug or name (or `company`) + `-` + the first 8 characters of the new
  company's own id (the whole id in the unlikely case those collide). Existing slugs are never
  changed; nothing routes by slug. `tests/integration/company-slug.test.ts`.
- Creating a company is all or nothing (2026-11, `services/companies.ts` `tryCreate`): for a
  company with the shared folder ("Companies without a shared folder" below), the
  repository and its seeded department folders first (async), then the company, owner
  membership, default departments and permission scopes in one `transactions.run`. Any failure
  rolls the rows back, removes the repository (`RepoStore.removeCompanyRepo`) and answers 503
  `COMPANY_CREATION_FAILED` (Japanese `error`, shown as is by the admin console). Before, a
  company without its repository, departments or scopes was created and reported as success.
  `tests/integration/company-seeding.test.ts`.
- `GET …/departments` and `GET …/departments/:id/stats` answer 500 when git cannot read them,
  never `success: true` with `[]` / "0 files, no folder" (a broken company looked like one
  without departments; a full folder looked empty in the delete warning).
  `departments-list.test.ts`, `department-stats.test.ts`.
- Rules follow the membership: removing a member deletes every rule naming them in that company
  (`deleteUserRules`, private folders included) and takes them off every members-only record's
  list (`RecordRepository.forgetMember`, `records.md` "Members-only records"; a group or department on a
  list follows who is in it), so re-adding them starts from nothing; a
  promotion to owner/admin deletes them too. `everyone` rules are untouched, so nothing starts
  inheriting. A removal and a role change run inside `holdingTickets.track`: every private folder
  the person stops reading gets a holding ticket in the same transaction (`private-folders.md`
  "Access removed").
- Invitations are single-use (`services/invitations.ts` `signUp`): a sign-up with `X-Invitation-Token`
  claims the invitation atomically (`signup_claimed_at`, released if the sign-up fails) and
  records the account (`signup_user_id`); a second sign-up with the link is refused; accepting is
  a compare-and-set on `used_by` and, for a claimed link, only by that account.
  `expiresInDays`: integer 1–30 (default 7).
- An invitation may carry 所属 (`departmentIds`, 2026-11-02, 管理画面の見直し 2-2): unique ids of
  the inviting company's departments (owner / admin, as for invitations; another company's id
  answers 400 like an unknown one, nothing created; `invitations.department_ids`, JSON). Accepting
  adds those `department_members` rows (created by the inviter) in the accept transaction,
  skipping a department deleted since; the app's first setup downloads exactly them
  (`download-choices.md`). The public `GET /invitations/:token` answers `inviterName` and
  `departmentNames` for the page (「〇〇さんが、（会社名）に招待しています」); `/api/config` answers
  `appDownloadUrl` (`APP_DOWNLOAD_URL`, https only, `lib/config.ts`). The page's 「アプリを開く」
  is `ai-company-builder://open?server=<origin>` (`admin/src/lib/app-link.ts`): the origin only,
  never the token. `account-security.test.ts` 「所属 on the link」, `admin/tests/invite.test.tsx`.
- Permission model: `resolveAccess` / `writeAccessSummary` / `canReadPrivateScope` live in
  `shared/core/permissions.ts` (moved from `server/src/lib/permissions.ts` in R2); storage in
  `adapters/sqlite/permission-store.ts` behind `ScopeRepository`. Reads: `services/permission-views.ts`
  (`/overview`, `/permissions`, `/me/capabilities`, `/me/write-access`, `managedFolders` for
  git-http's snapshot). Editor: `services/permission-editor.ts` (`canEditPath`, subjects, the
  outdated-app guard `guardWrite` — mutation + write-loss check in one `transactions.run`,
  rolled back by throwing, 409 `OUTDATED_CLIENTS`; also run by `PUT …/departments/:id/members`,
  since who belongs decides who writes under a department rule). With the default seed
  (`everyone: read + write` on the company scope) nothing is restricted. Rule subjects:
  `everyone`, `role`, `department` (the people who belong to it, 所属; `parseSubject` takes only
  a department of the actor's company — another company's id answers 400 `Unknown department`
  like one that exists nowhere — and a trigger refuses a row naming another company's
  department or none; who belongs is read from `department_members` with the rules as
  `memberIds`, never stored on the rule; deleting the department deletes the rules naming it;
  labelled 「〇〇に所属する人」), `group` (見える人のまとまり, only without the shared folder: "Groups
  and read-restricted places"), `user`. Managers (`departments/:id/managers`) may manage their

  departments' private folders and instruction files, and the skill files in their departments.
  **A private folder only when they read it** (owner decision 2026-12-13): one of their department
  they are not a reader of is not theirs to know of — no name, members, count or existence on any
  path — and its management (who reads it, make-public, delete) is the owners' / admins'.
  Why: managing a department is not reading it (`shared/core/permissions.ts`: a manager gets no file
  access by being one), and an HR or evaluation folder may be kept from the department's manager on
  purpose; letting the manager list it, or add themselves as a reader, would undo that.
  One check, `isHiddenFrom` (`shared/core/permissions.ts`), asked by every management path
  (`private-folders.md` "Names never leak").
- `PUT …/departments/:id/managers` replaces the whole list, so it acts on what the admin saw
  (2026-11-23, review R5-2): `expectedUserIds` (optional) is that list; when today's managers
  differ from it as a set, nothing is written and 409 `MANAGERS_CHANGED` (Japanese `error`)
  answers with today's `managers` (read and write in one synchronous stretch; checked before the
  membership check, so a manager who left since answers 409, not 400). Absent = replace
  as before (older admin pages, API callers). The admin's 「管理役を設定」 opens only on a loaded
  list (the menu item is disabled while it loads or after it failed, the row says
  「管理役を読み込めませんでした」 instead of 「管理役なし」), always sends it, and starts the form
  again from the 409's list. Tests: `tests/integration/permission-api.test.ts`,
  `admin/tests/managers-dialog.test.tsx` (mutation-checked).
- 「Skill を直せる人」 (`skill_editors`, `department_id` NULL = the whole company; `ScopeRepository`,
  `departments.replaceSkillEditors`, `permissionViews.skillEditing`): who else may change skill
  files (`push-check.md`). Owner/admin keep the lists (`GET|PUT /skill-editors`, admin 「Skill」);
  they reach the push snapshot and `/me/capabilities` as `skillEditing { everywhere, folders }`.
  No folder access by itself. 「全員が直せる」 (`skill_editing_settings`, owner decision 2026-11-05,
  off by default) answers `everywhere` for every member; the lists are kept. A department's rows follow its id through a rename and go with it;
  leaving the company removes the person's rows.
- Words (owner decision 2026-11-02): a department manager (`department_managers`) is
  **「部署の管理役」** on every screen, message and server sentence (admin console, app, push-check
  report, errors). 「責任者」 means only the owner of a 案件・プロジェクト (a type's `owner` field), and a
  business plugin's own role labels (e.g. 営業の責任者) stay as the plugin declares them. Identifiers
  (`department_managers`, `dept_manager`, `managerIds`) and wire markers do not change.

## Departments

Code: `routes/departments.ts` (HTTP) → `services/departments.ts` (rules) → the company handle's
`DepartmentRepository` (`companyData.forCompany(member.companyId).departments`)
/ the handle's `ScopeRepository` (SQLite) and `RepoStore` (`adapters/git-repo-store.ts`: shared-branch reads
from the bare repo via `lib/repo-folders.ts`, commits built in the bare repo by
`lib/bare-commit.ts` under `withCompanyLock`).

- (A company without the shared folder: the rows are the departments, below "Companies without a
  shared folder".) The file system is the source of truth; the DB holds display settings (order, icon, color,
  display name); the admin UI can also perform file operations.
- Listing (and `POST /sync`, stats): `git ls-tree` the shared branch (`main`, else `master`) of
  the company's bare repo — the non-hidden root directories — then return the DB rows (by
  `sort_order`) whose folder is among them. Nothing is ever pulled or checked out: a synchronous
  `git pull` of the old working clone on every list call once froze the whole process (all API
  and git-http traffic) for 42 s on a 7.7 GB clone.
- Access of a department created through `POST /departments` (owner decision 2026-11-06):
  its scope gets `everyone: read` + `department <id>: read + write` in the same transaction as
  the row (`seedDepartmentMemberWriting`, only when the scope has no rules yet): everyone reads,
  only the people who belong (`tasks.md` "Department membership") and owner/admin write; nobody
  belongs at first. Older departments and the company's default departments keep inheriting
  `everyone: read + write`; nothing is migrated. Test:
  `tests/integration/department-member-writing.test.ts`.
- Mutations have no working tree (`lib/bare-commit.ts`): a department folder is one entry of the
  shared branch's root tree, so create adds an entry (`.gitkeep`, `.personal/.gitignore` blobs,
  `mktree`), rename relabels it (its tree is reused), delete drops it; `commit-tree` (parent = the
  tip read, author/committer "AI Company Builder"), then a push from the bare repo to itself with
  `internalGitEnv()` — receive-pack runs the pre-receive checker (`push-check.md`). A member's
  push in between (the ref update loses) → the edit is redone on the new tip, up to 5 times.
  Then the DB is updated (a rename moves the department's scopes and its records — server
  records' folder, links to files under it: `records.md` "Links to files"). Why: the old working clone (`data/workdirs/<companyId>`: pull,
  `git mv`, `git add -A`) took 119 s for a 1 MB rename in a 13 GB company; now ~1 s, mostly the
  checker's start-up (`tests/integration/department-commits.test.ts`).
- A target name is taken when a root entry (folder or file) has the same `nameKey` (NFC, A–Z
  folded); a case-only rename is allowed. The source is found by exact name, then NFC (a Mac
  commits NFD). Delete reports the files / folders under the folder, hidden entries skipped
  (`countFilesInTree`, the count the old on-disk walk made). Missing source: rename and delete
  change nothing (true / 0, 0). Departments containing a private folder cannot be deleted or
  renamed; a reserved name is refused. A department holding items on the Skill shelf (a company
  without the shared folder) is not deleted either: 409 `SHELF_ITEMS_INSIDE` with the count
  (`plugins.md` "The Skill shelf").
- All of it runs under a per-company promise-chain lock (`withCompanyLock`,
  `lib/company-lock.ts`, port `CompanyLock`). Company creation (`services/companies.ts` →
  `adapters/git-repo-store.ts`) seeds the default department folders the same way (root commit;
  async, under the lock, before the 201). `gitAsync` with `timeoutMs` (adjustable with
  `setRepoGitTimeoutsForTests`): 60 s per local step, 300 s for the push, which kills git's whole
  process group, hook included, and fails the change (a seeding failure fails the whole
  company creation, below).

## Companies without a shared folder (owner decision 2026-11-07)

A company is made with the shared company folder (`folderKind: git`, the repository + sync, as
every company before; the default) or without (`none`: each member works in a folder of their own
PC). Side by side; an existing company is `git` (`companies.folder_kind`, `migrateCompanyFolderKind`,
default `'git'`, CHECK git / none). Chosen at `POST /api/companies { folderKind }` (operators, as
creating at all; anything else 400 `INVALID_FOLDER_KIND`), **not changeable later**. Answered as
`folderKind` by `GET /api/companies` and `GET /api/companies/:companyId` (old apps ignore it).
Rule and words: `shared/core/company-folder.ts` (only an exact stored `git` has a folder:
`storedCompanyFolderKind`). The services ask `services/company-folder.ts` (`CompanyFolders`: `has`,
`require` → 409 `NO_COMPANY_FOLDER` with a Japanese `error`, `departmentPlaceOf`) — a capability,
never a stand-in that pretends a repository exists. For `none`:

- Creation makes no repository (repo_path NULL); its records are indexed at once (core types).
- Departments are the rows (list, create, rename, delete change rows only; a folder name is taken
  once by `nameKey`; stats `{0, 0, exists: false}`); `POST /departments/sync` 409.
- 409 `NO_COMPANY_FOLDER`: `POST /private-folders`, `/files/*`, `/folder-sizes`,
  `/api/git/repos/:companyId`. git-http answers 404 for the company and its scope repositories
  (like a missing repository, before the membership check), whatever is on disk.
- Permission rules take the company, its departments and places named inside them (scope rows only:
  `/permissions/folders` lists the departments, and inside one the places below it that have rules;
  a path in no department is not found). Record places: departments and paths below them; company-path
  file links refused (`records.md`). Read restriction: "Groups and read-restricted places" below.
- Company Skills (plugin steps' `company_skill`) are none (`STEP_SKILL_MISSING`); company types from
  `.acb/types/` none.
- Read restriction without git: "Groups and read-restricted places" below (set on 「部署」: 「見られる人」).
  File links on records are a Drive file id + revision + fingerprint (also linked in a company with the
  folder, owner decision 2026-11-13), or an owner-only link to a file of the member's PC — no general upload (`records.md` "Drive and PC file links"; OneDrive later).
- Admin console: 「会社を作成」 asks 「全社フォルダ」 (使う（今までどおり）／使わない; `admin/src/lib/company-folder.ts`;
  one hint under it, `FOLDER_KIND_HINT`: sharing files through ACB or already elsewhere, and final);
  for `none` the menu has no 「フォルダ」 (the page, reached by URL, says why) and 「部署」 no
  「フォルダを取り込む」. Texts that speak of files being synced or downloaded have a `none` version
  (`NO_FOLDER_WORDS`, owner 2026-11-07): the invitation's 「所属する部署」 (the department is for
  affiliation, where records are placed and whom requests go to), the member role, removing a
  member, leaving the company, the home's 部署 step hint and its empty state; the members table has
  no 「最終同期」 and the home no 「しばらく同期していません」 (nobody syncs): `GET /home` answers
  `notSyncedRecently: []` for a `none` company (owner and manager views; `admin-home.ts`
  `syncAttention`, test `tests/integration/admin-home.test.ts`) and the admin ignores it there too. The desktop app's side:
  `sync.md` "Companies without the shared company folder".
- Test: `tests/integration/company-without-folder.test.ts`, `tests/unit/company-folder-kind-migration.test.ts`,
  `admin/tests/company-without-folder.test.tsx`.

## Groups and read-restricted places (見える人のまとまり, owner decisions 2026-11-07)

Who reads a department (or a place inside one) of a company **without** the shared folder, with
groups as a way to name the people. Companies with the shared folder are unchanged (read
restriction there stays private folders; groups cannot be named in their rules).

- **Groups** (`member_groups`, `member_group_members`; port `ports/groups.ts`, handle `groups`,
  `adapters/sqlite/groups.ts`; `services/groups.ts`, `routes/groups.ts`; contract
  `shared/types/groups.ts`): `GET|POST /groups`, `PATCH|DELETE /groups/:groupId`, `PUT
  /groups/:groupId/members { userIds }`. **Owners/admins only** — a member or a department manager
  gets 403 and no group name (nothing a member does needs one yet). A name once per company
  (`nameKey`, 409 `GROUP_NAME_TAKEN`, Japanese `error`), 1–40 characters (400 `BAD_GROUP_NAME`);
  members of the company only (400 `BAD_MEMBER`); ≤ 200 groups, ≤ 1000 members. A group holds
  exactly the members put in it (owners/admins are not added by themselves — they read everything
  anyway), never another group. Deleting one a rule names → 409 `GROUP_IN_USE` with `places` (the
  paths; owners/admins read all) — a place's readers change in the place, on purpose. Leaving the
  company takes the member out of every group (`removeMember`). Another company's group id = a
  group that does not exist (permission matrix rows + `CROSS`). Admin console: 「見える人のまとまり」
  (`/companies/:id/groups`, in the left menu for owners/admins since 2026-11-09, also linked from 「メンバー」
  and the readers dialog; `admin/src/components/groups/groups-page.tsx`).
- **The subject `group`** (`shared/core/permissions.ts`): `memberIds` read with the rules (absent =
  nobody), so a change of who is in a group applies at once. **Precedence**: user > (department ∪
  group: one level, unioned) > role > everyone — both are "a set of people", and putting someone
  into a group never takes away what their department gives on the same place; narrowing one person
  stays a user rule. `scope_rules`' CHECK gained `'group'` (`migrateGroupRuleSubject`: one rebuild,
  rows kept; triggers `scope_rules_group_insert|update` keep a group rule naming a group of its own
  company). `parseSubject` takes a group only without the shared folder (400 `Groups can be named
  only…`) and only from owners/admins. `bundle-place.ts` asks each group member as a representative.
- **Read-restricted places** (`ScopeWithRules.readRestricted`, filled by the permission store: a
  scope of a `none` company whose `everyone` rule denies read; never for a `git` company, whatever
  its rows say): `PUT /permissions/scopes/by-path` (and the per-rule routes) accept `canRead:
  false` on a department or a place inside one (`readRestrictable`; the company root still 400
  `READ_RESTRICTION_UNAVAILABLE`); a rule that edits must also read (400 `WRITE_NEEDS_READ`). Like a
  private folder, such a place **gates** everything inside it (`isGate`, resolveAccess step 5: a
  deeper rule narrows, never widens); owners/admins always read. Records placed there are read by
  its readers only — through `recordReader`, so every listing applies it (`records.md` "No
  leaks"). The outdated-app guard does not run for a `none` company (nobody pushes).
- **Only owners/admins change who reads** (owner decision 3): a manager's rule set that denies read
  anywhere, and any edit at or inside a read-restricted place (`canEditPath` refuses it), → 403
  `READERS_OWNER_ONLY`; a manager may take people off a department whose rule lets them read a
  restricted place, not add them (403 `READERS_OWNER_ONLY`, `task-settings.ts`); a department
  holding a restricted place cannot be deleted (409 `RESTRICTED_PLACES_INSIDE`: its records would
  fall back to the company's rules).
- **Names never leak** (as private folders, `private-folders.md`): `/me/write-access`
  (`writeAccessSummary` hides every unreadable gate), a manager's `/permissions` (unreadable
  restricted places and what is inside them left out) and `/permissions/folders` (nothing at or
  inside one for a manager — a listing of an open department leaves its restricted places out, audit
  #4) never name a place the caller cannot read; for a manager every permission-editor route
  (`/permissions/effective`, `/permissions/folders`, by-path, rules, move) answers a path at or inside a
  restricted place and a path that names no place (no department, no place with rules: `placeKnown`, in
  `canEditPath`, before the body is read) with the same 403, so none tells which it is — a manager
  therefore makes no new place (owners / admins do) — and moving rules that hold a restricted place
  inside is an owner's or admin's (`canMoveRulesOf`: it would open the place) (test
  `restricted-places.test.ts` 「an open department's manager…」). Left as they were: a rule or scope id
  the manager already knows answers 404 once deleted, 403 while it exists; move's 409
  `TARGET_HAS_RULES` says that rules lie below a place (no name); placing a record there
  answers the same `FOLDER_NOT_PLACEABLE` as a place that does not exist (a member places below a department only
  at or below a place made inside it, so a missing path is refused too; `POST /viewers` judges paths over
  `scopesKnownTo`, so one inside such a place is answered like a missing one — 2026-12-13); a meeting inside a gate is
  not named in its まとまり's step note (`plugin-steps.ts`). Department names stay visible to
  every member (they are the organisation, already in invitations and 所属): a restricted
  department hides its records and the places inside it, not its own name.
- **Admin console** (owner decision 2026-11-08): 「部署」 shows each department's 「見られる人」 (全員 / the
  chosen readers) in a company without the shared folder, and its dialog
  (`admin/src/components/departments/place-readers-dialog.tsx`, rules built by
  `admin/src/lib/place-readers.ts`) lets owners/admins choose 全員 or 選んだ人だけ (people — never
  owners/admins, who always read and are said to —, departments' people, groups) for the department
  and for places inside it (listed; 「場所を作る」 names a new one, made when its readers are saved;
  部署と同じ = no rules of its own). Only who reads is chosen: 選んだ人だけ sends `everyone: no read`
  + each reader reading, writing as its rule did (a new reader: as everyone did); 全員 for a
  department keeps its user / department / role rules and drops groups. A department manager sees
  their own departments' line and dialog read only (no group list asked); a git company is not
  offered it. Test: `admin/tests/place-readers.test.tsx` (mutation-checked).
- **Audit**: every change of who reads goes to `permission_history` (append-only: action, who,
  when, detail JSON): groups (`group-*`: name / members) and rules through the permission editor
  (each place's rules before and after); **所属** (`department-members`: `departmentId`, `before`,
  `after` member ids — `PUT …/departments/:id/members` in the change's transaction, an invitation's
  所属 on accepting (by its inviter, `via: 'invitation'`), and a member leaving the company
  (`via: 'left-company'`, also `group-members` for each group they were in)); private folders' readers
  (`private-folder-members`: `scopeId`, `path`, `before` / `after` viewers and editors, `PUT
  /private-folders/:id/members`); a department deleted (`department-delete`: `departmentId`,
  `folder`, `members` = who belonged, in the delete's transaction) and a private folder created
  (`private-folder-create`: `scopeId`, `path`, `after` = its first viewers and editors; owners /
  admins are implicit, as in `private-folder-members`), and holding tickets opened or cancelled
  when someone stops / starts reading a private folder again (`holding-ticket`,
  `holding-ticket-cancel`: `private-folders.md` "Access removed"), and who reads a sent mail (`mail-visibility`:
  `from`, `to`; `outbound-mail.md` "Who reads a sent mail"). The holding place adds `holding-received`, `holding-expired`, `holding-erased` (`private-folders.md` "Holding: the
  member's upload") and `holding-taken`, `holding-discarded`, `holding-downloaded` ("Holding: review"). No endpoint reads it yet.
- Tests: `tests/unit/permissions-groups.test.ts`, `tests/integration/restricted-places.test.ts`
  (each guard mutation-checked; 所属 history, a department deleted), `private-folders.test.ts` (a
  folder's creation), `company-without-folder.test.ts`, `plugin-steps.test.ts` (the note),
  `private-folders.test.ts` and `account-security.test.ts` (history), permission matrix + `CROSS`,
  `admin-contract.test.ts`, `admin/tests/groups.test.tsx`, `admin/tests/place-readers.test.tsx`.

## Admin home

`GET /api/companies/:companyId/home` (`routes/admin-home.ts` → `services/admin-home.ts`) is the
admin console's home (管理画面の見直し 2-1): 「最初にやること」 and 「対応が必要なこと」 in one answer.

- Owner / admin: six steps, each judged from the company's own data — a department exists; two
  or more members; every department has someone who belongs to it (所属; a 部署の管理役 is only
  counted as a hint); Google usable (`byOperator`: the operator registers it, owner decision
  2026-11-02); a minutes folder chosen; 「会社の休みを確かめた」. The last is the one mark set by
  hand (`PUT /home/holidays-checked { checked: true }`, owner/admin; table `admin_setup_marks`
  behind the handle's `tasks`; the first time is kept). Attention: the overview's lists
  (`permission-views.ts`) plus the count of one meeting's outputs made twice, the plugins that
  are on but cannot run, 「気になる動き」 of the last 7 days (`securityAlerts`, `security-alerts.md`), and the
  members without a department (`withoutDepartment`; 「このままでよい」 is `PUT /home/without-department`, a second
  kind of mark: `tasks.md` "所属なし"). Both views: `holding { waiting, expiringSoon }`, the held items the caller may review and those the
  clock discards within 7 days (`private-folders.md` "Holding: review").
- A department manager who is not an owner / admin: no steps; only the sync and app state of the
  members who belong to the departments they manage (and the held items they review). Blocked syncs and orphaned rules are left
  out (their paths may name a private folder the manager does not read). Anyone else 403.
  Test: `tests/integration/admin-home.test.ts`.

## The user manual (取説, owner decision 2026-11-23)

The members' manual is Markdown in the repository (`manual/pages/<page>.md`, Japanese; pictures
`manual/images/<scene-id>.png`, named from a page as `../images/<scene-id>.png`; the pictures are made
by the UI screenshot generator), built into a static site when the server image is built and served
by that server at `/manual/` — so a self-hosted server shows the manual of its own version.

- **Build** (`src/cli/build-manual.ts` → `lib/manual-build.ts`, `lib/manual-render.ts`; the
  Dockerfile's `manual` stage; by hand `pnpm --filter @ai-company-builder/server manual:build` →
  `server/manual-site/`, gitignored): unified + remark (GFM) → rehype, **raw HTML dropped** (no
  `allowDangerousHtml`), heading ids (rehype-slug, unprefixed so the app can open a heading), then
  rehype-sanitize's GitHub schema, then our own page frame (title, `manual.css`, ← 目次). A link must be
  another page (`x.md` / `./x.md#…` → `x.html…`, which must exist), an anchor, `http(s)://` or
  `mailto:`; a picture `../images/<name>.png|jpg|jpeg|webp` that exists (→ `images/<name>`): anything
  else **stops the build** (a broken manual never ships). Only pictures a page shows are copied.
  `manual.css` = the design tokens' `primitives.css` + `theme.css` (the `.dark` block moved under
  `prefers-color-scheme: dark`: no script) + the page's own rules. The site is flat:
  `<page>.html`, `manual.css`, `images/…` and `manifest.json` (format 1: pages with titles, every
  file's path, sha256 and size; written last). Its file-name rule and parser are
  `shared/core/manual.ts` (`isManualFilePath`, `parseManualManifest`), the app's too.
- **Signed-in accounts only** (owner decision 2026-11-23, replacing the first "public on purpose"):
  `signedInElse(…)` (`routes/guards.ts`, the usual session check: the browser's cookie or the app's
  session cookies) on `/manual` and `/manual/*`. **Any account signed in on this server**, whatever its
  company: the manual is the same for every company, so no membership is asked. Without a session
  every path — `/manual`, a page, a picture, the manifest, one that names nothing — gets the same
  answer, so nothing tells which files exist: a browser opening a page (`Accept` holding
  `text/html`) → 302 to the admin console's `/login?redirect=<path>` (its `safeRedirect` takes only
  same-origin paths — control characters, line separators and `\` refused, raw or percent-encoded,
  and the URL-parsed path returned, so `manualSiteOf` judges what will open; the page then opens
  the manual as a whole page, `admin/src/app/login/page.tsx`,
  and says 「ログインすると使い方を見られます。」); the return path is the requested file when
  `isManualFilePath` accepts it, else `/manual/index.html` — never outside `/manual/`. Anything else
  → 401 `Unauthorized` (text). Both carry the headers below, `Cache-Control: no-store` and
  `Vary: Accept`; the guard runs before the ETag check, so a kept ETag opens nothing.
- **Serving** (`routes/manual.ts`, `lib/manual-site.ts`; `MANUAL_DIR`, default `<cwd>/manual-site` =
  `/app/manual-site` in the image, read per request). **Only a file the manifest names**
  is answered, opened with `O_NOFOLLOW` as a regular file ≤ 20 MB; everything else — a file that only
  sits in the folder, a folder (no listing), `..` raw or encoded, a hidden name, another case, a link —
  is 404 `Not found` (or the app's own 404 when the path never reaches the route). Headers: CSP
  `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none';
  frame-ancestors 'none'` (no script source at all), `nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control:
  private, no-cache` (no shared cache keeps it for someone not signed in) + a strong ETag (the
  sha256; `If-None-Match` → 304), so a new version shows at once.
  `/manual` redirects to `/manual/index.html` (not `/manual/`: Next.js would send that back to
  `/manual`). Not built → 404 everywhere.
- Behind Caddy only `/api/*` reaches the api; the admin console forwards `/manual` and
  `/manual/*` to it (`admin/src/proxy.ts` matcher; a rewrite passes the request's headers, the
  session cookie included, as for `/api/*`), so `PUBLIC_URL/manual/` works without a Caddy
  change (`deployment.md`).
- The app shows it in the HTML viewer and exports it (`files-and-editor.md` "The user manual").
- Tests: `tests/integration/manual.test.ts` (no script survives whatever the Markdown holds; links /
  pictures rewritten and refused; the build never replaces a folder it did not make; every file
  served to a signed-in account with the headers; 304; files beside the site, listings, traversal raw and
  encoded, hidden names, a link in place of a listed file: 404; not built: 404; without a session
  the same 401 for index, page, picture, stylesheet, manifest, unknown paths and a kept ETag, and for
  a browser the sign-in redirect whose return path stays inside `/manual/` (`//`, `%2F`, `..%2F`,
  `%5C`, `https:` paths → the index) — each guard
  mutation-checked, except rehype-sanitize, a layer kept on purpose behind the raw-HTML drop and the
  link / picture rules, which already hold every case it would), the permission matrix's two rows
  (200 / 301 for every signed-in caller, 401 signed out; built from the repository's `manual/`),
  `tests/security/auth-guards.test.ts` (no longer public), `admin/tests/login.test.tsx` (back to the
  manual as a whole page).

## The administrator guide (管理者・FDE の手引き, 2026-11-24)

`manual-admin/pages/<page>.md` (and `manual-admin/images/`, shot from the real admin console with a fictional
company by `pnpm manual-admin:shoot`: `manual-admin/README.md`; the build needs the folder only when a page shows a
picture) is the counterpart of the user manual for owners, admins and FDEs.
Everything of "The user manual" above holds for it — the build (`build-manual.ts manual-admin
manual-admin <out>`, `MANUAL_SITES` in `lib/manual-build.ts`: only the `<title>`'s site name
differs; `pnpm … manual-admin:build` → `server/manual-admin-site/`, gitignored; the Dockerfile's
`manual` stage builds both, a broken page fails the image), the file rules and manifest
(`shared/core/manual.ts`), the serving (`routes/manual.ts` builds both sites' routes from one
`siteRoute`; `MANUAL_ADMIN_DIR`, default `<cwd>/manual-admin-site` = `/app/manual-admin-site`), the
headers, `private, no-cache` + ETag, the signed-out answers (401, or the sign-in redirect whose return
path stays inside `/manual-admin/`), the admin console's proxy (`/manual-admin`, `/manual-admin/:path*`)
— except who reads it:

- **An owner or admin of at least one company on this server**, whichever (`fullAccessSomewhereElse`,
  `services.access.hasFullAccessSomewhere` over the memberships port, **on every request**: a role taken
  away counts at once). The guide is the same for every company, so no company is named or checked.
- **Anyone else signed in** (a member, a 部署の管理役, an account in no company) gets, for every path —
  the bare prefix, a page, the manifest, with or without `Accept: text/html` or a kept ETag — exactly
  the answer of a path that names nothing: 404 `Not found`, the strict headers, `no-store`, no ETag,
  no `Vary`. Why 404, not 403: a member then cannot tell the guide (or which pages) is there, as a
  non-member cannot tell a company exists (`companyMember`); and a 403 would read as "ask for access",
  which is not something to grant. The guard runs before the ETag check.
- The admin console's sign-in page goes back to a `/manual-admin/…` path as a whole page
  (`manualSiteOf` in `admin/src/lib/redirect.ts`, on the path `safeRedirect` normalised) and says
  「ログインすると管理者の手引きを見られます。」. The menu shows 「管理者の手引き」 (a new tab on
  `/manual-admin/index.html`) to an owner / admin of this company or of any company in their list
  (`showsAdminGuide`, `admin/src/components/app/app-shell.tsx`).
- Tests: `tests/integration/manual-admin.test.ts` (owner, admin, a member here who is admin elsewhere,
  an admin of another company only → every file with the headers, 301, 304; a member, a manager, an
  account in no company, a member of two companies → the not-found answer for every path and header;
  an admin demoted → refused at once; traversal raw and encoded; not built → 404; signed out → 401 /
  the redirect inside `/manual-admin/`; built with no images folder; the repository's `manual-admin/`
  builds — each guard mutation-checked), the permission matrix's two rows (owner / admin / the
  outsider, who owns another company: 200 / 301; member, manager: 404; signed out: 401; built from
  the repository's `manual-admin/`), `tests/security/auth-guards.test.ts` (its routes start with
  `fullAccessSomewhereElse`), `admin/tests/admin-guide.test.tsx` (who sees the menu entry),
  `admin/tests/login.test.tsx`, `admin/tests/lib.test.ts` (`manualSiteOf`), and the Docker images
  workflow's smoke step (both sites in the image, 401 without a session).

## The minimum app version (owner decision 2026-12-14)

One setting, one check, so supporting old desktop apps is a number the owner raises instead of branches in code.

- **The setting**: `MIN_APP_VERSION` (`lib/config.ts` `minAppVersion`, `major.minor.patch`, e.g. `0.8.0`; in
  `.env` / `docker-compose.yml`). Unset or empty = off: every app answered. Any other value stops the server at start
  (`index.ts`): a typo must neither lock everyone out nor silently do nothing.
- **The rule**: `shared/core/client-version.ts` `meetsMinimumAppVersion` — the build's major.minor.patch against the
  minimum; a pre-release (`-dev`) and the commit date never matter; a version that does not parse never meets it.
- **The check** (`routes/app-version-gate.ts`, `app.use('/api/*')` right after the client-activity record, so a
  refused app's version still reaches the admin's members page): a request that carries `X-ACB-Client-Version` — every
  request of the app: API, its AI's record-token calls (`/api/records-ai`, sent by main's fetch), git — and is older, or
  unparsable, gets **426** `{ success: false, error: 「…アプリを新しくしてください…」, code: 'APP_UPDATE_REQUIRED',
  minVersion, appDownloadUrl }` before any route runs; git-http the same words as `text/plain` (git shows it as
  `remote: …`). **A build from before the header** (commit `15a4a52a9`, 2026-10-21; every 0.x build has it) is refused
  the same way, recognised by how it speaks (`appWithoutVersion`): Node's fetch (User-Agent `node` / `undici`) with
  the session cookie, or git (`git/…`) with Basic auth. Any other request without the header is never judged: the
  admin console in a browser (`Mozilla/…`), outside services and scripts (no session cookie), and — whatever they
  send — `/api/webhooks/`, `/api/oauth/` and the key broker's relay `/api/broker/` (routes the app never calls).
  Not gated even for an old app: `GET /api/config`, `GET /api/me`, `/api/auth/**` — so an old app stays signed in and
  reaches its company list, which shows the refusal's `error` as its load error (every released app does) — and
  `GET …/me/events` + `GET …/me/agent-policy`, so raising the minimum never cuts an emergency stop to an old app that
  is still running (`agent-stop.md`). `/api/auth/**` is whole on purpose: sign-up with an invitation works too (the
  new account then meets the refusal). Not a permission: routes still decide who may do what.
- **The app** (since this change): `client-identity.ts`'s fetch wrapper hands a 426 `APP_UPDATE_REQUIRED` from the
  server to main with the server it came from (`features/app-update/ipc.ts`, kept until quit for that server: after
  the member points the app at another server it is not shown, and a late answer from the earlier one is not taken;
  `appUpdate:required`, `appUpdate:state`), and the renderer draws
  `features/app-update/components/AppUpdateBanner.tsx` over every screen (never in place of one: an unsaved edit stays
  mounted; 「小さくする」 folds it to a small button so it never hides a control) with 「新しいアプリをダウンロード」 when
  the server has `APP_DOWNLOAD_URL`, else 「管理者から受け取ってください」. The consultations' batched read
  (`record-views`) takes a 426 as unreachable, never as an older server to read one record at a time.
- **Raising it**: look at each member's app version on the admin console's members page first; once raised, an
  older app can only sign in or out.
- **Known gaps**: a pre-header build is told apart by its User-Agent, which a script could imitate — it only gets
  refused, never more access (the staging kit's seeder, `staging/seed.mjs`, speaks the same way: staging leaves
  `MIN_APP_VERSION` unset); git's 426 is shown by sync as a connection failure (the banner from the app's API calls explains it); a consultation in
  its own window (「別ウィンドウで開く」) shows no banner, the main window does; an app released before this change
  reads a 426 on the consultations' batched read as an older server and asks once per record (≤ 200 every 3 minutes
  while it runs) — each answered at the entrance with no database or git work.
- Tests: `tests/unit/min-app-version.test.ts`, `tests/integration/app-version-gate.test.ts` (inventory over every route
  of `src/app.ts`: gated unless listed in `NOT_GATED` / outside /api in `NOT_APP`, each with its reason — a new route
  is covered the day it is added; mutation-checked), `client/tests/app-update-required.test.ts`.

## Request log

stdout is shared by every company on the server, so the request log (`lib/request-log.ts`,
mounted first in `app.ts`; it replaced `hono/logger`, which printed URLs with their query) holds
only what troubleshooting needs: `[http] <request id> <METHOD> <route pattern> <status> <ms>ms`
plus `company=` / `user=` (opaque ids, never names or emails) and route parameters listed in
`OPAQUE_PARAMS` whose value looks like an id. Never the URL, a query string, a file path, folder
or private-folder name, search term or token (an invitation `:token` is not printed). The request
id is returned in `X-Request-Id` (also on responses a handler built itself, e.g. git-http) so
support can find a member's request. The user id is noted by whoever authenticated the request
(`getUserFromRequest`, git-http's token check: `noteRequestUser`). Detailed per-company history
belongs in the per-company, access-controlled records (`agent_events`, `broker_history`,
`push_rejections`…), not in this log.

Where the time went (2026-11-19, stage 0 of reducing the apps' polling): after `<ms>ms` the line
carries `db=<ms>` always and `git=<ms>` / `ext=<ms>` when used (two decimals), and `app=<build>`
last when `X-ACB-Client-Version` parses as a build (`parseClientVersion`; any other value is left
out). Each is the **union** of that request's operations of the kind (overlapping ones — two git
processes, a statement inside a transaction — count once), not exclusive time: `db` = inside
better-sqlite3 (prepare, run / get / all / iterate, exec, pragma, whole transaction functions;
synchronous, so also time the event loop was blocked), `git` = a git process of the request
running (`timeGitProcess` in `lib/git-exec.ts`: gitAsync, company-files' spawns, git-http's
http-backend; still running when the line is written counts until then), `ext` = waiting for
another service's response headers (`adapters/upstream-timed.ts` around the relay's
`UpstreamClient`). The I/O boundaries report into the `OperationMetrics` port
(`ports/operation-metrics.ts`: a fixed category, start and end only), implemented by
`requestOperations` in `lib/request-log.ts` (the request is found through its
`AsyncLocalStorage`, so another request's time is never added) and wired in `composition.ts`
(`timeSqliteCalls` patches better-sqlite3's prototypes once, so every connection — app, auth, the
accounts adapter's — is timed and no repository or service knows). Overhead: ~0.1 µs per
SQLite call. Once a minute `index.ts` starts `lib/load-log.ts`'s line (unref'd timer, never from
`composition.ts`): `[load] <s>s req= cpu=<%> loop_p50= loop_p99= loop_max= rss=<MB> db= git= ext=`
— the event loop's lateness beyond its 10 ms timer (`monitorEventLoopDelay`), the process's CPU
over the period, request lines written, and the server-wide union of each kind (requests and
timers). Numbers and fixed words only. Tests: `tests/unit/request-timing.test.ts`,
`tests/unit/load-log.test.ts`, the line's shape in `tests/integration/request-log.test.ts`.

Errors are logged with `logError(tag, fixed sentence, err, ids)` (`lib/error-log.ts`), never
`console.error(…, err)`: a git error's message is its command line and stderr (paths, private
folder names, the push checker's rejections). The line holds the sentence, the error's kind
(`name`, id-shaped `code`, git's exit code / signal), `request=<id>` (the same id as the request
line and `X-Request-Id`, carried by `AsyncLocalStorage` in `lib/request-log.ts`) and the stack's
code locations — not the message. git-http drains `git http-backend`'s stderr without logging
it, and no longer logs the member's email or `PATH_INFO`. Services may import `lib/error-log`
(listed in `layering.test.ts` with that reason). Tests: `tests/unit/error-log.test.ts`, and
`tests/integration/request-log.test.ts` (a git failure naming a private folder in three routes).
An error no route handled reaches `app.onError` (`app.ts`): it is logged the same way
(`[http] Unhandled error in a request: <kind> request=<id>`) and answered with the fixed
500 `{ error: 'サーバーでエラーが起きました', code: 'INTERNAL' }` (no message, no stack; an
`HTTPException` keeps its own answer); an unknown path answers 404
`{ error: 'Not found', code: 'NOT_FOUND' }`. Routes still answer their own errors first. Test:
`tests/integration/unhandled-errors.test.ts`. Test: `tests/integration/request-log.test.ts` (captures
every console output while sending paths, search terms, a relay `?key=` token and an invitation
token).

## Async only

All git in request handlers is async (`execFile`, `lib/git-exec.ts`).
`tests/security/no-exec-sync.test.ts` refuses `execFileSync` / `spawnSync` / `execSync` anywhere
in `server/src` outside an allow-list (today only startup-time `configureBareRepo` in
`lib/git-server/index.ts`). Spawned searches are queued and bounded (`company-files.md`).

## Jobs on a timer

Started once per process by `index.ts` (never by `composition.ts`, which tests import), timers
unref'd: the AI action log's retention (daily), outbound mail bodies' retention (daily) and the
**server clock** (`services/server-clock.ts`, every 5 minutes; `notifications.md` "The server
clock"; it also runs 「気になる動き」's sweep, `security-alerts.md`, and makes scheduled jobs' occurrences, then
starts their runner without awaiting it, `jobs.md` "The clock"; closes holding tickets and keeps the holding place's
retention, `private-folders.md`; and settles sends / Drive puts a stopped process left
`sending`: `outbound-mail.md` "A send left half-done", `google-drive.md` "A put left half-done"),
and the `[load]` line (every minute, "Request log"; it only reads counters). A new time-based job goes into the server clock rather than a timer of its own, and
keeps its rules: never runs the AI, writes records only through the engine's writers, takes
each company through its own handle with a per-company limit and a yield between companies,
refuses to overlap itself, and derives everything from stored rows (a restart or a second run
changes nothing more).

## Database and data

- SQLite through better-sqlite3 (no ORM): `data/app.sqlite` (app) and `data/auth.sqlite`
  (Better Auth; one WAL connection for the process, `lib/auth.ts` `authDb`, also used by
  `/api/config` and the sign-up check — `tests/unit/auth-db.test.ts`). Schema: one module per area in `server/src/db/schema/` (company, permissions, agents,
  broker, records, plugins, connectors, fixed-payloads, tasks, content-store, outbound-mail,
  notifications, ai-runs, jobs, insights, tomari), each with its tables, indexes and migrations; `server/src/db/index.ts`
  `initDatabase` is the one ordered entry point: every area's `CREATE TABLE IF NOT EXISTS` in one
  batch at startup (a new area goes in its `SCHEMA` list), then the migrations in a fixed order,
  then the permission seeding. Columns added later get an idempotent check-then-`ALTER TABLE`
  (e.g. `migrateInvitationClaims`). A migration that runs an adapter stays in `db/index.ts`
  (`migrateRecordContents`); tests import every migration from `src/db`.
- Paths: `lib/config.ts` is the one place reading `DATA_DIR` (default `<cwd>/data`), `REPOS_DIR`
  (`<DATA_DIR>/repos`), the key broker's `BROKER_KEK_FILE` (outside `DATA_DIR`,
  `key-broker.md`), the plugin shelf's `PLUGINS_DIR` (outside `DATA_DIR`, `plugins.md`), `COMPANY_CREATION_POLICY` and `OPERATOR_USER_IDS` (read per call), the holding place's `HOLDING_DIR` (default `<DATA_DIR>/holding`, `private-folders.md`), the limits on receiving a push `PUSH_MAX_SIZE` / `PUSH_MIN_FREE_DISK` (`pushLimits`, read per call; `push-check.md` "Limits on receiving"). `<DATA_DIR>/workdirs` (the old working clones) is no longer used; a
  leftover one can be deleted.
- Imports from `shared/` go through the `server/shared` symlink (`/app/shared` in the image):
  `import … from '../../shared/types'`, `'../../shared/core/permissions'`.

## Tests

`cd server && npx vitest run tests/<path>` for what you touched; `tests/unit`, `tests/integration`
(real git-http and hooks), `tests/security` (auth guards, path traversal,
no-exec-sync). CI runs the whole suite on ubuntu ("Server tests").

- **Fake HubSpot** (`tests/fakes/hubspot/`, milestone 3 P2): an in-memory Hono app answering the
  CRM calls the HubSpot plugin makes in HubSpot's documented shapes (v3 and dated
  `/crm/<api>/<YYYY-MM>/…` paths; deals get / list / search / update, deal properties and
  pipelines, companies, owners, notes with the 214 note → deal association, account details
  with a `portalId` per fake — another fake is another account; milestone 4: deals create /
  archive, meetings create / get / search / archive with the 212 meeting → deal association,
  contacts and deal → contact associations, the unique-value custom property
  `acb_operation_id` on deals and meetings — a duplicate is 409 `CONFLICT`, `?idProperty=`
  finds it at once while search misses new objects for `searchIndexDelayMs` —, and the
  meeting scopes as a setting, `meetingScopes`, because HubSpot does not document them),
  `pat-fake-…` keys
  with per-key scopes (403 `MISSING_SCOPES`), read-only values (400), rate limits (429) and
  faults (delay, 500, a write applied whose answer never arrives, a change made "in HubSpot").
  Tests pass `createFakeHubSpot().app` in; staging runs `pnpm fake:hubspot` (127.0.0.1:4010,
  `/__fake/*` control routes, refuses `NODE_ENV=production`). Never in the image (the Dockerfile
  copies `src/` and `shared/` only) and never imported from `src/` (`layering.test.ts`). Test:
  `tests/unit/fake-hubspot.test.ts`.
- **Fake Google** (`tests/fakes/google/`, milestone 4 G2): the same kind of app for the Google
  connector — OAuth 2.0 (`/o/oauth2/v2/auth` with a chosen "signed-in" account, deny, or
  withheld scopes; `state` and an S256 PKCE challenge required; `/token` for code + verifier
  and refresh; `/revoke`; `/oauth2/v3/userinfo`), Calendar v3 events, Meet v2 conference
  records / smartNotes / transcripts (`docsDestination`), Drive v3 file metadata
  (`version`, `modifiedTime`) and text export (BOM + CRLF, 10 MB → 403
  `exportSizeLimitExceeded`; with only `drive.meet.readonly` a file Meet did not create is 404),
  a binary file's bytes (`alt=media`) with one `Range` (206 / 416 as Drive answers; `setDriveFileBytes`, `paceMedia`,
  `mediaAnswers` — how each answer ended, `aborted` when the caller closed it —, `misanswerNextMedia`),
  Gmail `messages.send` and its media upload `/upload/gmail/…/messages/send?uploadType=media`
  (stored decoded in `fake.sent` with `via`, the raw message and its attachments; a From that is
  not the token's account is refused), and Sheets v4 (spreadsheets.get / batchUpdate, values get / batchGet / update /
  batchUpdate / append / clear / batchClear; scopes per token, each spreadsheet's editors and
  readers → 403 PERMISSION_DENIED; `fake.spreadsheet(id)`). Google's paths on one origin, so a practice redirect maps Google's hosts by path
  (the table is in `fake-google.ts`). Practice values: secrets `fake-google-secret-…`, tokens
  `ya29.fake-…` / `1//fake-…`; scopes enforced per token (403 `PERMISSION_DENIED`). Faults:
  delay, 500 / 429, a send stored whose answer never arrives, revoked access (`invalid_grant`),
  oldest refresh token dropped past the per-account limit, an event or a minutes document
  changed. Seed (`seed.ts`, `GOOGLE_SEED`): `sato@div.example` with a sales meeting
  (`suzuki@` / `yamaguchi@a-corp.example`, the fake HubSpot's deal 1000000001 contacts), an
  internal-only meeting and a follow-up whose notes hold an instruction-like line. Staging runs
  `pnpm fake:google` (127.0.0.1:4011, `/__fake/*`, refuses `NODE_ENV=production`). Same rules
  as the fake HubSpot (not in the image, not imported from `src/`). Test:
  `tests/unit/fake-google.test.ts`.

- Who reaches a company repository over git HTTP (members with a live session; others 401 /
  403 / 404 on info/refs, upload-pack and receive-pack, repository unchanged; only the two smart
  services): `tests/integration/git-http-access.test.ts`. `..%2F` company ids and repository
  names sent to every route that builds a repository path, against a sentinel repository next to
  `REPOS_DIR`: `tests/security/path-traversal.test.ts`.
