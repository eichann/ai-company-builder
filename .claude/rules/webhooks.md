---
paths:
  - "shared/core/outside-events.ts"
  - "shared/types/webhooks.ts"
  - "server/src/services/webhooks.ts"
  - "server/src/routes/webhooks.ts"
  - "server/src/ports/webhooks.ts"
  - "server/src/adapters/sqlite/webhooks.ts"
  - "server/src/db/schema/webhooks.ts"
  - "server/tests/integration/webhooks.test.ts"
  - "server/tests/unit/outside-events.test.ts"
  - "server/tests/fixtures/plugins/sample-inbox/**"
  - "server/src/lib/address-limit.ts"
  - "server/tests/unit/address-limit.test.ts"
  - "server/tests/integration/webhook-address-limit.test.ts"
---

# Webhooks: events from outside (外の出来事を受け取る口)

Owner decisions 2026-12-01 (and Codex's review of the design, adopted the same day): work may start when an outside
service pushes something to ACB, and **adding an integration adds no core code**. The core holds, once: the webhook
endpoint (verify → kept once → normalized by a declaration), later a generic runner of declared outbound operations,
and the checkpoint (関所: allowed destinations, caps, stop, records). Integrations: ① the counterpart conforms to
ACB's standard (no code), ② a plain REST API by declaration only (auth kinds and signature schemes from a small fixed
list in the core; what fits is narrower than "any REST API" — what does not fit is not forced into a declaration),
③ plugin code in a sandbox — not before plugin inspection and signing; until then a counted exception as one adapter
behind a port (D13). Design memo (owner's inbox, internal): 「外の出来事を受け取る口の設計（案）」 2026-12-01. **No
service name in this code** (D13: `no-service-names.test.ts`): a service's event types and fields come from its
connector's declaration (`events`, `signature`, contract 3, `plugins.md`).

PR 1 (this state): events are checked, kept once and shown to owners / admins. **Nothing runs on an event yet**
(routing to a role, jobs, the outbound runner, polling: later PRs).

## The standard (`shared/core/outside-events.ts`; a released counterpart reads it — it only grows)

- **Wire: Standard Webhooks.** `POST /api/webhooks/:endpointId` (public, `publicRoute`; `PUBLIC_ENDPOINTS`). No
  company in the URL: the endpoint id `wh_` + 256 random bits in base64url (43 characters) is the whole address,
  unguessable, and the server finds the company from the endpoint row. Headers `webhook-id`, `webhook-timestamp`
  (Unix seconds of signing, renewed on every attempt), `webhook-signature` (space-separated `v1,<base64>`, at most 5
  looked at — two during a rotation); signed content `<webhook-id>.<webhook-timestamp>.<exact body>`
  (`outsideSignedContent`); the secret `whsec_<base64 of 32 random bytes>`, whose **decoded bytes** are the HMAC key
  (`webhookSecretKey`). The window is the declared `max_age` (≤ 60 min; the standard value is 5 min), either side.
  The vector in `tests/unit/outside-events.test.ts` is published in the design memo.
- **The body is ACB's envelope**: `{ id, version, type, occurred_at, data }`, JSON ≤ 64 KiB, read as **strict UTF-8
  with a BOM kept** (`TextDecoder` fatal, `ignoreBOM`: the HMAC over the text covers exactly the bytes; not UTF-8 →
  the same 401). `webhook-id` must equal `id` (one id per event, whichever way it comes; a repaired event re-sent keeps
  it). `version` an integer this build reads (`OUTSIDE_EVENT_VERSIONS`: 1; else `UNSUPPORTED_VERSION`). `type` a plain
  name (`OUTSIDE_EVENT_TYPE_RE`, else `BAD_ENVELOPE`): a declared event; **a type the declaration does not name is
  accepted and not used** (owner decision 2026-12-01: 200 `{ ok: true, ignored: true }`, no event row, only
  `webhook_endpoints.ignored_count` + the last type name and time, shown to admins as `ignored`; nothing of its data is
  kept; only after the signature and the stops, and only for an otherwise well-formed envelope); or `acb.test` (`OUTSIDE_TEST_EVENT_TYPE`: a signed test, kept and shown, never routed, needs no
  declaration, keeps nothing of `data`). `occurred_at` ISO 8601 with a zone (normalized to UTC; ordering only, never
  the window).
- **Typed fields** (`readOutsideEnvelope`; declaration: an event field's `kind` id / code (+ `values`) / number /
  boolean / date and `required`, `EVENT_FIELD_KINDS` in `plugin-declaration.ts`): an endpoint takes events only from a
  connector whose every event field declares its `kind` (else `problem: no-signature`). An `id` field holds only
  `EXTERNAL_ID_RE` (no space, `@`, `.`, `/`), a `code` one of its values, a number a finite number, a date an ISO date
  / time. A required field missing or null, or any field of the wrong shape → `BAD_ENVELOPE`. Fields not declared and
  keys beside the five are dropped silently. **What this guarantees and what not**: no free text, sentence or address
  can be stored in a field; a counterpart could still put an id-shaped value that means something else.
- Answers: 200 `{ ok: true }` / `{ ok: true, duplicate: true }` (= **durably kept**, never "the work is done") /
  `{ ok: true, ignored: true }` (an undeclared type: accepted, not used, not kept — the sender neither retries nor lists
  it as failed); 400 `{ error: BAD_ENVELOPE | UNSUPPORTED_VERSION }` (do not retry automatically: keep it in the
  sender's failure list, repair, re-send with the same id); **401 empty** for every reason before the signature
  passed; 413 empty; 429 `OVER_LIMIT` + `Retry-After: 60`; 503 `STOPPED` + `Retry-After: 300`. The sender retries
  everything but 2xx / 400 / 401 / 413 with backoff and jitter up to a common cap, follows no redirect, and after the
  cap (or a 401) keeps the event in a failure list it can re-send by hand with the same id (design memo §4-1).

## The order of a delivery (`services/webhooks.ts` `receive`)

id's shape → size → vault on (503: server-wide) → the endpoint's company from its id (`WebhookEndpointDirectory`, the
control plane's one lookup: `company-scoped-sql.test.ts` lists it) and the endpoint **through that company's handle
only** → its connector: installed, the very package on the shelf (fingerprint), `role: connector`, Standard Webhooks
declared, every event field typed, and **still on the connection the secret was made for** (`connection_id`; after
`connection/renew` nothing is taken — `problem: connection-changed` — until a new secret binds the new connection,
and the old secret gets no grace there) → headers, window, one `v1` signature made with the current secret or the one
before it while its grace lasts (each compared in constant time) → switches: the endpoint's `enabled`, the connector
install's `enabled`, the operator's stop file, the company's signed list (P3, `plugin-trust.md`: problem `not-signed`) → `webhook-id` = envelope id, the envelope → **after the last await, in
one synchronous stretch**: the endpoint, its sealed secrets and the install are read again (a stop, a revocation, a
new connection or a connector switched off while the delivery waited wins: 503 / 401; a normal rotation does not,
the matched secret still signs) → one transaction (`take`): a second delivery (same plugin, connection, outside id) →
`duplicate`, the limits (`OUTSIDE_PER_MINUTE` 120 per endpoint, `OUTSIDE_PER_DAY` 5 000 per company in 24 h, all
endpoints together — one noisy endpoint can use the company's day) → `over-limit`, else kept. A second delivery of a
kept id with a different body is still `duplicate`: the first one kept stands (a counterpart repairs only what ACB
refused). Every refusal before the signature is the same empty 401 (an unknown endpoint after one HMAC over the body
too), so the answer tells nothing; **the time is not uniform** — an existing endpoint also costs a few reads, up to
two unseals and up to three HMACs, and shows whether a grace secret exists — so it can hint that an id exists to
someone who already holds the 256-bit id. Opened secrets are kept in memory 5 minutes per endpoint and sealed value
(≤ 1 000; a new or revoked secret is a new sealed value, never served from there), so unsigned requests do not unseal
each time. Logs: only `over the limit` after a signature (never a body, header or secret); nothing before the
signature is logged by the service (the address limit's count-only line is the one exception, below).

Unsigned and wrongly signed requests are limited per client address **before** any of this ("The address limit"
below); each one that passes still costs a body read up to 64 KiB, a few indexed reads and, with fresh headers, up to
three HMACs over the body (an unseal only on a cold cache). **One server process**:
the `UNIQUE` key holds for every writer of the same database; the read-again before the write is exact within one
process — a second process (or a second database) would need the stop and the write decided in the database together.

## The address limit (`lib/address-limit.ts`, mounted in `app.ts`; owner decision 2026-12-01)

One middleware, `app.use('/api/webhooks/*', addressLimit(webhookAddressLimits()))`, right before the intake's route:
it answers before the body is read, the endpoint looked up or a secret opened (an operations guard; the service's
rules above do not depend on it). Production's Caddy is a stock build without a rate-limit module, so the limit is here.

- **The client address**: the socket's peer; only when that peer is a trusted proxy (`TRUSTED_PROXIES`, IPs / CIDRs,
  default `127.0.0.1,::1`; entries that are neither are ignored with one count-only line) the right-most
  `X-Forwarded-For` hop that is not itself a trusted proxy — a client can prepend anything, only what the proxy
  appended is believed; an entry that is not an IP stops the walk (the hop to its right counts). IPv4-mapped IPv6 is
  its IPv4; **IPv6 counts per /64**. Behind Docker's published port the api's peer is the compose network's gateway
  (not loopback), so the compose files set `127.0.0.1,::1,172.16.0.0/12,192.168.0.0/16` (`deployment.md`): with the
  default loopback-only trust every caller would share the gateway's one budget. The port binds to loopback, so only
  the host's proxy (or a LAN peer under `BIND_ADDR=0.0.0.0`, which could then pick its own key) reaches it that way.
- **Two token buckets**, a whole minute's worth as the burst: `requests` (`ACB_WEBHOOK_REQUESTS_PER_MINUTE`, 600) per
  address takes one per request; `failures` (`ACB_WEBHOOK_FAILURES_PER_MINUTE`, 60) per **address and endpoint id**
  (`webhookFailureScope` in `routes/webhooks.ts`: the path's id when it has the id's shape, else the address alone)
  takes one per request and gets it back when the answer is 2xx, 429 or 503 (kept / refused by a cap or a stop, not
  the sender's fault). So refusals (401 / 400 / 413 / 404 / 500 …) and requests still running count against the
  strict one, deliveries only against the wide one (above the intake's 120 a minute per endpoint, so one sending
  address can serve several companies). Why per endpoint: an outside service sends for all its customers from the
  same addresses, so one company's wrong secret (or someone else's account at that service aimed at made-up ids)
  must not stop another company's deliveries. What remains: made-up ids from one address are bounded only by
  `requests`, and one address over 600 a minute in all is refused for every endpoint — raise
  `ACB_WEBHOOK_REQUESTS_PER_MINUTE` if a real sender comes near it.
- **Refused**: 429, empty body, `Retry-After` (seconds until both buckets hold a token), `Cache-Control: no-store`.
  The sender retries a 429 with backoff ("Answers" above).
- **Bounded memory**: at most `ACB_WEBHOOK_LIMIT_ADDRESSES` (10 000) keys per bucket kind, least recently seen
  dropped first (a dropped key starts again full); keys are a normalized address (+ a 46-character id) — a flood of
  new addresses or ids costs a fixed amount, never more.
- **Log**: at most one line a minute, `Webhooks: address limit refused N request(s) since the last line` — no address,
  header or body; once per process `Address limit: a private peer sent X-Forwarded-For but is not in TRUSTED_PROXIES …`
  (the proxy is probably outside the list — every client then shares its one budget); entries of `TRUSTED_PROXIES`
  that are not an IP / CIDR, or `/0` (trust everyone), are ignored with a count-only line.
- `X-Forwarded-For` entries with a port (`1.2.3.4:5678`) are not read (Caddy writes none). **When an edge (CDN /
  load balancer) goes in front of Caddy**, Caddy must list it in its own `trusted_proxies`, or every client arrives
  as the edge's few addresses and shares their budget.
- **What it is not** (stated to the owner): in memory and per process — a restart forgets it, a second instance has
  its own; it slows one address (or one /64), not a flood from many addresses (a holder of a /48 has 65 536 /64s),
  and cannot stop volumetric DDoS. That
  is the edge's job (CDN / WAF), planned with the move to AWS or before outside customers.
- Sign-in's limit is Better Auth's own (`server.md` "Sign-in") and does not use this.

## Storage (`db/schema/webhooks.ts`, behind the company handle `webhooks`; hard to undo — kept minimal)

- `webhook_endpoints`: one per company and connector plugin (`UNIQUE(company_id, plugin_id)`); `ignored_count`,
  `ignored_last_type`, `ignored_last_at` (undeclared types: a count and a name, nothing else); `secret_sealed` and,
  during a rotation's grace, `previous_secret_sealed` + `previous_valid_until` (vault purpose `acb-webhook-endpoint`,
  bound to company + endpoint; **re-wrapped with the broker's keys by `rewrapAll`**, `WebhookSecretRewrap`, whose write
is a compare-and-set on the sealed value read — a rotation or revocation made during the re-wrap wins, so a re-wrap
never brings a revoked secret back, and the lost write counts as failed; the operator's `cli/rotate-broker-kek.ts` calls it, `key-broker.md` "Rotating the KEK");
  `secret_version` (+ 1 per rotation / revocation, the compare-and-set key); `connection_id`; who / when created,
  secret set, changed.
- `outside_events`: plugin, **the package it came under** (`plugin_version`, `plugin_fingerprint`), `connection_id`,
  `endpoint_id` (NULL = not through an endpoint: polling later), outside id, **`envelope_version`**, type, times,
  `fields` (declared fields only, each of its shape), `state` (`received`; **no CHECK** — later PRs treat an unknown
  state as stopped and change it in one place). Kept once per `(company_id, plugin_id, connection_id, external_id)`.
  This is the receipt only: work made from an event will be its own rows with their own once-only key, and **the
  retention here must never remove an event whose work is not settled** (a later PR's rule).
- Retention: the **server clock** (`expireWebhookEvents` → `webhooks.expire`) removes events received over 30 days ago,
  every company, whether new ones arrive or not — **except an event whose work is `open`, `stopped` or `needs_person`** (`outside-works.md`). 30 days is for the admin's delivery check and for a correctly
  re-signed late re-send of the same id to still be a duplicate — not only the 5-minute window.
- Triggers: no row moves to another company (an event not to another endpoint either); an event's endpoint is of its
  own company.

## The owners' / admins' API (`routes/webhooks.ts`, contract `shared/types/webhooks.ts`)

`GET /webhook-endpoints` (endpoints with `url`, `problem`, the declared `eventTypes`, `secretVersion`,
`previousValidUntil`, `lastReceivedAt`; events newest first, 50 a page, `?before=<receivedAt>~<id>` from `nextBefore`,
or `?eventId=` for one outside id; `&pluginId=` narrows the endpoints and events to one connector **before** the page is
cut, for its admin page — it only narrows what an owner / admin sees anyway), `POST /webhook-endpoints { pluginId }` (409 `WEBHOOK_NOT_POSSIBLE` + `problem`;
one per connector: 409 `WEBHOOK_ENDPOINT_EXISTS`), `POST /webhook-endpoints/:endpointId/secret { secretVersion }`
(**normal rotation**: a new secret; the one before keeps signing `WEBHOOK_ROTATION_GRACE_HOURS` = 24 h, so the sender
can send both signatures meanwhile; a second rotation within the grace keeps only the secret it replaces, the older
one stops), `POST /webhook-endpoints/:endpointId/revoke { secretVersion }` (**emergency**: a
new secret, the one before stops at once), `PUT /webhook-endpoints/:endpointId/enabled { enabled }`. A
`secretVersion` that is not the current one → 409 `WEBHOOK_SECRET_CHANGED` with the current version (checked first and
again in the `UPDATE … WHERE secret_version = ?`: two at once, one wins). A new secret binds the connector's
connection of now; after a connection change it keeps no grace. Owners / admins (members 403, others 404; permission
matrix rows + `CROSS`). The secret (`whsec_`, 256 bits) is answered only by create / rotate / revoke, never listed,
logged or stored in plain text. **Records**: each create / rotate / revoke / on / off writes one `plugin_history` line
(`webhook-create`, `webhook-rotate`, `webhook-revoke`, `webhook-enable`, `webhook-disable`; ids, versions, the grace's
end, `connectionChanged` — never a secret) in the same transaction as the change; the connector's own connection
change is its `connection` line.

## Tests

`tests/integration/webhooks.test.ts` (each guard mutation-checked: the signature, the window either side, the signed
id = the envelope id, the endpoint's / connector's / operator's stops after the signature, the package fingerprint,
Standard Webhooks and typed fields each required alone, the connection binding and no grace across it, an unreadable
secret, the grace and its end, the revocation, the stale version (and two at once), the read-again before the write
(the endpoint switched off, the connector switched off, its package or outside account changed, the endpoint's
connection changed, a revocation — and a normal rotation that does not stop it — each made while the delivery waits on
the operator's stop file), the history lines, an undeclared type ignored and counted (never kept), both limits, a re-delivery at the limit still `duplicate`, retention
through the server clock without arrivals, paging,
owners/admins only; layered on purpose, each alone enough: the pre-check and `UNIQUE` for one endpoint per connector,
the stale-version pre-check and the compare-and-set, the grace check at matching and at the read-again, the
duplicate check and `ON CONFLICT`, the body limit and the service's size check), `tests/unit/outside-events.test.ts`
(the standard, the published vector, the declaration's `standard_webhooks` and typed fields), `tests/unit/broker-vault.test.ts`
(the re-wrap of webhook secrets and its compare-and-set), the permission matrix, `auth-guards.test.ts`, `company-scoped-sql.test.ts`.
The address limit (each mutation-checked): `tests/unit/address-limit.test.ts` (`X-Forwarded-For` ignored from an
untrusted peer, the right-most untrusted hop, garbage stops the walk, IPv4-mapped, /64, the LRU bound, refill and
`Retry-After`, each status that gives the failure token back or not, a running request holding it, failures per
scope with requests per address, `/0` refused, the untrusted-private-peer warning, one log line a minute without an
address, the settings) and `tests/integration/webhook-address-limit.test.ts` (through `app.ts`: 429 before
`services.webhooks.receive` runs, a spoofed header from an untrusted peer, the forwarded client behind the proxy, one
endpoint failing behind a shared address does not stop another).

The admin console shows the endpoints and the events on each connector's page (its tab 「知らせ」, `outside-works.md` "The admin console");
the events list now also answers each event's `state` and `routedWorkId` (additive).
