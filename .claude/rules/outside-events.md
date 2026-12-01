---
paths:
  - "shared/core/outside-events.ts"
  - "shared/types/outside-intake.ts"
  - "server/src/services/outside-intake.ts"
  - "server/src/routes/outside-events.ts"
  - "server/src/ports/outside-intake.ts"
  - "server/src/adapters/sqlite/outside-intake.ts"
  - "server/src/db/schema/outside-intake.ts"
  - "server/tests/integration/outside-intake.test.ts"
  - "server/tests/unit/outside-events.test.ts"
---

# Events from outside (外の出来事を受け取る口)

Owner decisions 2026-12-01: work may start when an outside service pushes something to ACB, and **adding an
integration adds no core code**. The core holds, once: the intake (verify → kept once → normalized by a declaration),
later a generic runner of declared outbound operations, and the checkpoint (関所: allowed destinations, caps, stop,
records). Integrations: ① the counterpart conforms to ACB's standard (no code), ② a plain REST API by declaration only
(auth kinds and signature schemes from a small fixed list in the core), ③ plugin code in a sandbox — not before
plugin inspection and signing; until then a counted exception as one adapter behind a port (D13). Design memo (owner's
inbox, internal): 「外の出来事を受け取る口の設計（案）」 2026-12-01. **No service name in this code** (D13:
`no-service-names.test.ts`): a service's event types, fields and signature header names come from its connector's
declaration (`events`, `signature`, contract 3, `plugins.md`).

PR 1 (this state): events are checked, kept once and shown to owners / admins. **Nothing runs on an event yet**
(routing to a role, jobs, the outbound runner: later PRs).

## The standard (`shared/core/outside-events.ts`; a released counterpart reads it — it only grows)

- `POST /api/outside-events/:companyId/:intakeId` (public, `publicRoute`; `PUBLIC_ENDPOINTS`), JSON body ≤ 64 KiB
  (`OUTSIDE_EVENT_MAX_BYTES`; `hono/body-limit` before reading, and the service again): `{ id, type, occurred_at,
  data }`. `id` `OUTSIDE_EVENT_ID_RE` (the same event always the same id), `type` a declared event, `occurred_at`
  ISO 8601 with a zone (normalized to UTC; ordering only, never the signature's window), `data` optional object.
  Declared fields only (`readOutsideEnvelope`): a field not declared and keys beside the four are dropped silently; a
  declared field holding anything but a text ≤ 256, a finite number, a boolean or null refuses the envelope.
- Scheme `hmac_sha256_ts_body` (`CALL_SIGNATURE_SCHEMES`): the declared timestamp header = Unix seconds of signing
  (renewed on every attempt), the declared signature header = `sha256=` + lower-case hex HMAC-SHA256(secret,
  `<timestamp>.<exact body>`) (`outsideSignedText`); window = the declared `max_age` (≤ 60 min), either side.
  The vector in `tests/unit/outside-events.test.ts` is published in the design memo.
- Answers: 200 `{ ok: true }` / `{ ok: true, duplicate: true }`; 400 `{ error: BAD_ENVELOPE | UNKNOWN_EVENT_TYPE }`
  (do not retry); **401 empty** for every reason before the signature passed (unknown company or intake, connector
  missing / changed / without a signature, headers, window, HMAC, another intake's secret); 413 empty; 429
  `OVER_LIMIT` + `Retry-After: 60`; 503 `STOPPED` + `Retry-After: 300` (retry later). Nothing but a signed request
  learns more than 401 — except 503 when the vault is off, which is server-wide and says nothing of a company.

## The order of a delivery (`services/outside-intake.ts` `receive`)

The route reads the body as **strict UTF-8 with a BOM kept** (`TextDecoder` fatal, `ignoreBOM`), so the HMAC over
the text covers exactly the bytes sent; bytes that are not UTF-8 → the same 401. Then: ids' shape → size → vault on
→ the intake **inside the URL's company only** (`forCompany(...).outsideIntake`) and its connector: installed, the
very package on the shelf (fingerprint), `role: connector`, the declared scheme the one this build verifies, and
**still on the connection the secret was made for** (`outside_intakes.connection_id`; after `connection/renew` the
intake takes nothing — `problem: connection-changed` — until a new secret binds it to the new connection) →
headers' shape, window, HMAC with the intake's own secret (opened from the vault just before, bound to company + row)
→ switches: the intake's `enabled`, the connector install's `enabled`, the operator's stop file (`shelf.isStopped`)
→ envelope → **after the last await, in one synchronous stretch**: the intake, its sealed secret and the install are
read again (a stop or a new secret made while the delivery waited wins: 503 / 401) → one transaction (`take`):
forget events received over 30 days ago, a second delivery (same plugin, connection, outside id) → `duplicate`, the
limits (`OUTSIDE_PER_MINUTE` 120 per intake, `OUTSIDE_PER_DAY` 5 000 per company in 24 h, all intakes together —
one noisy intake can use the company's day) → `over-limit`, else kept. Logs: only `over the limit` after a signature
(never a body, header or secret); nothing before the signature is logged, so an unsigned caller cannot fill the log.
**Not yet**: a limit on unsigned requests before the lookup (each costs a body read up to 64 KiB, a few indexed
reads and, with fresh headers, one local unseal + HMAC) — the reverse proxy's limit for now, a token bucket in PR 7;
timing can tell an existing intake id from an unknown one (ids are random UUIDs).

## Storage (`db/schema/outside-intake.ts`, behind the company handle `outsideIntake`; hard to undo — kept minimal)

- `outside_intakes`: one per company and connector plugin (`UNIQUE(company_id, plugin_id)`); the id is in the URL
  (not a secret); `secret_sealed` by `vault.sealConnector` with purpose `acb-outside-intake` (`broker-vault.ts`;
  like the Slack app's secrets it is not in `rewrapAll` yet — an unreadable secret shows as `problem:
  secret-unreadable`, fixed by a new secret); `connection_id` (the connection the secret was made for); who / when
  created, secret set, changed. No history
  table yet (design E10).
- `outside_events`: plugin, `connection_id` (the install's; a new outside account is a new connection), `intake_id`
  (NULL = not through an intake: the polling of a later PR), outside id, type, times, `fields` (JSON of declared fields
  only), `state` (`received`; **no CHECK** — SQLite cannot change one without a rebuild). **Never a body, subject or
  address.** Kept once per `(company_id, plugin_id, connection_id, external_id)`, whichever way it came.
- Triggers: no row moves to another company (an event not to another intake either); an event's intake is of its own
  company.

## The owners' / admins' API (`routes/outside-events.ts`, contract `shared/types/outside-intake.ts`)

`GET /outside-intakes` (intakes with `url`, `problem`, the declared `eventTypes`; the newest 50 events), `POST
/outside-intakes { pluginId }` (needs the vault and a connector with a signature: 409 `INTAKE_NOT_POSSIBLE` with
`problem`; one per connector: 409 `INTAKE_EXISTS`), `POST /outside-intakes/:intakeId/secret` (a new secret; the old
one stops at once — no grace yet, design E4; it binds the intake to the connector's connection of now), `PUT /outside-intakes/:intakeId/enabled { enabled }`. Owners / admins
(members 403, others 404; permission matrix rows + `CROSS`). **The secret** (`IdGenerator.newToken`, 256 bits hex) is
answered only by create and rotate, never listed, logged or stored in plain text.

## Tests

`tests/integration/outside-intake.test.ts` (each guard mutation-checked: HMAC, window either side, the intake's /
connector's / operator's stops after the signature, the package fingerprint, the connection binding, an unreadable
secret, the re-read before the write (a stop, a connector switched off and a new secret during the wait), a second
delivery kept once and still `duplicate` at the limit, both limits, retention, owners/admins only; layered on purpose, each alone enough: the pre-check and
`UNIQUE` for one intake per connector, the duplicate check and `ON CONFLICT`, the body limit and the service's size
check), `tests/unit/outside-events.test.ts` (the standard, the published vector), the permission matrix,
`auth-guards.test.ts`, `company-scoped-sql.test.ts`.
