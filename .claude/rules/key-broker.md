---
paths:
  - "shared/core/key-broker.ts"
  - "server/src/ports/secret-cipher.ts"
  - "server/src/ports/key-broker.ts"
  - "server/src/adapters/local-secret-cipher.ts"
  - "server/src/adapters/kek-file.ts"
  - "server/src/adapters/sqlite/key-broker.ts"
  - "server/src/services/broker-vault.ts"
  - "server/src/cli/generate-broker-kek.ts"
  - "server/src/cli/rotate-broker-kek.ts"
  - "server/src/composition/broker-vault.ts"
  - "server/tests/unit/local-secret-cipher.test.ts"
  - "server/tests/unit/broker-kek.test.ts"
  - "server/tests/unit/broker-audience-diff.test.ts"
  - "server/tests/integration/broker-access-changes.test.ts"
  - "server/tests/unit/broker-vault.test.ts"
  - "shared/types/key-broker.ts"
  - "server/src/services/key-broker.ts"
  - "server/src/routes/key-broker.ts"
  - "server/tests/integration/key-broker.test.ts"
  - "admin/src/app/companies/*/advanced/ai-safety/keys/**"
  - "admin/src/components/key-broker/**"
  - "admin/src/lib/key-broker.ts"
  - "admin/tests/key-broker.test.tsx"
  - "server/src/services/broker-tokens.ts"
  - "server/tests/integration/broker-tokens.test.ts"
  - "server/src/services/broker-relay.ts"
  - "server/src/routes/broker-relay.ts"
  - "server/src/ports/upstream.ts"
  - "server/src/adapters/upstream-https.ts"
  - "server/src/adapters/upstream-practice.ts"
  - "server/tests/integration/broker-practice-upstream.test.ts"
  - "server/src/lib/net-ranges.ts"
  - "server/src/lib/request-log.ts"
  - "server/tests/integration/broker-relay*.test.ts"
  - "server/tests/integration/broker-records.test.ts"
  - "server/tests/unit/net-ranges.test.ts"
  - "server/tests/unit/broker-relay-definition.test.ts"
  - "server/src/services/own-broker-keys.ts"
  - "server/tests/integration/own-broker-keys.test.ts"
  - "server/src/services/broker-key-check.ts"
  - "server/tests/integration/broker-key-check.test.ts"
  - "client/shared/broker-keys.ts"
  - "client/shared/broker-env.ts"
  - "client/electron/services/broker-token-store.ts"
  - "client/tests/broker-*.test.ts"
  - "client/electron/features/broker/**"
  - "client/src/features/settings/own-keys*"
  - "client/src/features/settings/hooks/useOwnKeys.ts"
  - "client/src/features/settings/components/OwnKeysSection.tsx"
  - "client/src/features/settings/components/MoveEnvKeysCard.tsx"
  - "client/src/features/settings/hooks/useEnvKeyMove.ts"
  - "client/src/features/chat/relayNeeds*"
  - "client/src/features/chat/components/BrokerKeyNeededCard.tsx"
  - "client/src/features/chat/hooks/useOwnKeyService.ts"
  - "client/tests/broker-key-card-ui.*"
  - "client/tests/ui/broker-key-card.spec.ts"
  - "server/src/services/google-relay.ts"
---

# API key broker (「API キー」): the vault, the admin page, short-lived tokens

The server holds the company's API keys; the AI only ever gets a short-lived token, and the
relay (K4) swaps it for the real key on the way upstream. Owner decisions
(2026-10-22 … 10-30): keys are never returned in plain text; a **company key** (owner/admin
registers it; two dials: which departments' work × which people, + per-person exceptions) and a
member's **own key**
(that member only); skills ask for a **service**, and per service the company picks
「会社の鍵だけ／自分の鍵だけ／会社優先」 (defaults: a service that acts as a person → own key
only; a tool or company system → company key only); members may register own keys (default
on) for destinations the admin allowed. Stage 1 has **no KMS** and **no issuer-side IP
restriction**; it covers every API call the app makes (chat skills; tools started from the
app until they were removed on 2026-12-13). Order: K1 vault → K2 admin page → K3 tokens → K4 relay (Gemini → OpenAI → Anthropic)
→ K5 log and stop → K6 app → K9 generic relay → K7 migration → K8 own keys (K8 was moved
up by the owner, 2026-10-30: right after the two dials).

## Vault (K1)

- **Envelope encryption** (`ports/secret-cipher.ts`, `adapters/local-secret-cipher.ts`): each
  key gets a random 256-bit data key that encrypts the value (AES-256-GCM, 96-bit nonce); the
  data key is wrapped by the key-encryption key (KEK) and stored with the KEK's id
  (`local:<16 hex>`, a one-way fingerprint). Both layers bind the context
  `{ purpose, companyId, keyId }` (`brokerSecretContext`), so a row copied elsewhere does not
  open. A KMS later is a new `KeyWrapper`; `vault.rewrapAll()` re-wraps data keys only (the
  ciphertext never changes, nothing is registered again). `envelopeSecretCipher(current,
  previous)` opens rows of a retiring KEK while they are re-wrapped. `rewrapAll` also re-wraps webhook endpoints'
  signing secrets (`webhooks.md`: current and previous, a compare-and-set per row) and the connections' secrets
  (below, "Rotating the KEK").
- **KEK source**: `BROKER_KEK_FILE` (`lib/config.ts`), loaded once by `adapters/kek-file.ts`
  in `composition.ts`. The file holds 32 random bytes as base64. Refused (broker off, reason in
  the log, never the value): unset / empty / a character device (compose mounts `/dev/null`
  when `BROKER_KEK_HOST_FILE` is not set) → `not-configured`; unopenable → `kek-unreadable`;
  not 32 bytes of base64 → `kek-invalid`; readable by group/others or inside `DATA_DIR`
  (database backups would carry it) → `kek-insecure`. The server starts either way and logs
  `Key broker: on (key-encryption key local:…)` or `Key broker: off — <reason>`.
  **Nothing generates a KEK automatically.** Operators run `src/cli/generate-broker-kek.ts
  <path>` (new file only, `0600`, prints the path and id, never the key; refuses a path inside
  `DATA_DIR`) — in production through `docker compose run --rm --no-deps -v /etc/acb:/kek api
  node --import tsx src/cli/generate-broker-kek.ts /kek/broker-kek` (`.env.example`,
  `docs/self-hosting/README*.md`). Keep a copy off the server (password manager).
- **Rotating the KEK** (owner decision 2026-12-14, audit 中10): `src/cli/rotate-broker-kek.ts <previous KEK
  file> <new KEK file>` (its own composition root; both files checked like the server's; refuses the same KEK
  twice) runs `vault.rewrapAll()` over everything sealed under the KEK — broker keys, webhook secrets
  (current and previous), the Google client secret, members' refresh tokens (`connector_grants`, Google and
  Slack; only active grants, compare-and-set) and the Slack app's three secrets — through
  `composition/broker-vault.ts` `brokerVaultOver`, the one list the server uses too. Left out on purpose: a
  sign-in started in the last 10 minutes (`oauth_pending`, single use: the member presses 「… で許可」 again).
  Contexts are built only by `broker-vault.ts` (`grantSealContext`, `slackAppSealContext`,
  `googleClientSealContext`), so a secret is re-wrapped under exactly the binding it was sealed with.
  A row changed while it runs (broker keys too: `rewrap` compares the ciphertext and wrapped key read) keeps its newer value (compare-and-set) and counts as failed. Prints counts and
  one-way ids, never a key; exit 1 when anything failed — then some secrets are under the new KEK and some
  under the previous one, so the api stays stopped and both files are kept until a re-run says 0 failed (it
  re-wraps only what is left), or `data/` is restored from the backup. It reads `.env` like the server and
  refuses a `DATA_DIR` without the database (an empty one would report success). **Procedure** (`docs/self-hosting/README*.md`
  "Rotating the KEK"): generate a new file → stop `api` → back up `data/` → run the command (`docker compose
  run` with each file mounted read-only on its own — the api's user cannot enter the root-only folder — and a
  new dated name each time) → only on 0 failed: point `BROKER_KEK_HOST_FILE` at it and start `api` (log: the new id) →
  store the new copy in the password manager, destroy the previous one once checked. The api is stopped
  because a running server holds only the previous KEK. Database backups taken before the rotation still
  need the previous KEK (keep it as long as those backups). Tests: `tests/unit/broker-vault.test.ts`
  (each kind re-wrapped and opened with the new KEK alone, a stopped grant never brought back),
  `tests/unit/broker-kek.test.ts` 「rotating」 (the command end to end, refusals).
- **Tables** (`db/schema/broker.ts`): `broker_keys` (scope `company`|`user` + `owner_user_id`,
  `service`, `display_name`, `last4`, the sealed value `cipher_scheme`/`ciphertext`/`nonce`/
  `tag`/`wrapped_key`/`kek_id`, JSON `destinations` {hosts, pathPrefixes, models}, JSON
  `audience` {allDepartments, departmentIds, everyone, addUserIds, removeUserIds}, JSON `caps`
  {requestsPerDay, tokensPerDay, requestsPerMemberPerDay, tokensPerMemberPerDay},
  `allow_private_content`, `status` active|disabled, created/updated/by, `secret_updated_at`),
  `broker_services` (per company and service: `category` person|tool|system, `rule`,
  `own_key_hosts`, `read_only`, `default_key_id` = the chosen company key, below), `broker_settings` (`member_keys_allowed`, default on while no row),
  `broker_history` (every change; JSON without any secret).
- **Write-only**: `BrokerKeyRepository.list/find` never return the sealed value; only
  `sealed()` does, and only `services/broker-vault.ts` calls it. `vault.reveal()` is for the
  relay after it has validated a token — no route reaches it, and its result is never returned
  or logged. `vault.seal()` is the only way in.
- Input rules are `shared/core/key-broker.ts`: service names `^[a-z0-9][a-z0-9_-]*$` (≤ 40),
  built-in services (gemini, openai, anthropic, hubspot with their hosts; a built-in key may
  name only its service's hosts, `builtinHostsOutside`), destination hosts are exact
  (no wildcard, IP, `localhost`, `.local`, `.internal`), path prefixes, model ids,
  `checkBrokerSecret` (printable ASCII, 8–4096, never an `acb_tok_` token; its errors never
  quote the value), the audience (`parseBrokerAudience`, `upgradeBrokerAudience`,
  `companyKeyPeople`, `companyKeyCoversDepartment`, `decideCompanyKey`, `settleCompanyKey`),
  `chooseBrokerKeySource`.

## Admin API and page (K2, owner/admin)

`routes/key-broker.ts` → `services/key-broker.ts`, under `/api/companies/:id`; shapes in
`shared/types/key-broker.ts` (`BrokerView`), pinned by `admin-contract.test.ts`:
`GET /broker`; `POST /broker/keys` (company key; `destinations` default to a built-in service's
hosts or a generic service's host, required otherwise; its answer alone adds `createdKeyId`, the new key's id, so a
page that registered it chooses exactly that key — never guessed from the list); `PUT /broker/keys/:keyId/secret`; `PATCH /broker/keys/:keyId`
(an own key: `status` only); `DELETE /broker/keys/:keyId`; `PUT /broker/services/:service`
`{ category, rule, ownKeyHosts }`; `PUT /broker/services/:service/own-keys { allowed }` (the one
switch, below); `PUT /broker/services/:service/read-only { readOnly }` (the relay only reads,
below); `PUT /broker/services/:service/default-key { keyId | null }` (which company key the
service uses, below); `PUT /broker/settings` `{ memberKeysAllowed?, internalHosts? }` (the relay's internal-host exception, card 「社内の宛先（例外）」). Every change
answers the whole view (`Cache-Control: no-store`) and writes `broker_history`
(`BrokerChangeDetail`: create / replace (last4 before → after) / update (changed fields) /
delete / service / settings; the GET carries the latest 50). Check order who → body → rules;
registering or replacing without a KEK → 503 `{ code: 'BROKER_OFF' }` (metadata edits,
disable and delete still work). Audience departments must be the company's, people its members.

- **Who may use a company key: two steps** (owner decision 2026-12-12; before it, two dials of 2026-10-30 that both
  gated). ① **Who may use it** — a set of people the server decides per key, read on **every call** (a removal from a
  department, a group or the key counts at the next call, `validate` re-decides): `everyone` (全員), the people who
  belong (所属, `department_members`) to `memberDepartmentIds`, the people in `groupIds` (見える人のまとまり,
  `member_groups`), `addUserIds` always, `removeUserIds` never (even under 全員) — `companyKeyPeople`, `BrokerPerson`.
  **所属 not readable grants nothing through a department, never 全社** (`peopleOf` reads it, null on a failure). The two
  lists are optional in `BrokerAudience` (absent = none: keys saved before keep their meaning, and an admin page that
  does not know them still type-checks). ② **Which work it is for** (`allDepartments` = 全社, or `departmentIds`) is
  **only a clue among two or more keys the member may use**: the folder the app sends (`department`, mapped by
  `pathKey`, `departmentIdOfFolder`) narrows them to the keys whose work covers it, when that leaves any — it never lets
  a key in and never empties the choice. `decideCompanyKey`: none live → no key; one → it (whatever the clue); several →
  narrowed → one → it, else the connection key, else the chosen key, else `key-not-chosen`; not narrowed (no clue, or
  none covers it) → the same, but `unsettled` leaves the member their own key under 会社優先 (`settleCompanyKey`), else
  `key-not-chosen`. Never by order. Not 全社 still needs at least one department (400).
  **Premise kept, not reinterpreted literally**: the memo read the old work dial as 「その部署の人全員」. 所属 starts empty
  for every department, so that reading would take keys away from everyone; instead the people of an existing key are
  exactly those of the old dial ② (`everyone` / added / removed), and the work dial became the clue. Keys get people by
  所属 or group only when an admin sets `memberDepartmentIds` / `groupIds`.
  **Before / after** (`server/tests/unit/broker-audience-diff.test.ts`, 4,000 seeded companies × every person, clue,
  rule, own key, stopped / not: 288,000 calls): the people of every key are unchanged; every call that got a company key
  or `key-not-chosen` before gets the same; the only changes are calls the old work dial refused — they now get the
  member's usable key (30,036 calls), and under 会社優先 a member who used their own key for that reason now gets the
  company key (9,175); never `key-not-chosen` in place of a key they used.
  `PATCH` with an audience that omits the two lists keeps the stored ones (an admin page from before 12/12); `[]` clears.
  Such an older page also sends `removeUserIds: []` under 指定した人 (removals meant nothing there before): while the key's
  people come by 所属 or group, the stored removals stay (union) — an older page can take people off, never bring one
  back (`brokerAudienceAfterSave` in shared/core, the one place that merges). What is stored always keeps the
  invariant that nobody is both added and removed (`brokerAudienceConflict`): an older page adding by name someone a
  kept removal takes off gets 400, nothing changed (`broker-access-changes.test.ts`). The admin form sends back the lists
  and every removal it holds; while a key's people come by 所属 or group it offers 所属・グループのとおり / 使える /
  使えない（除外） per person (`personChoiceOptions`), so someone taken off is shown and kept off. The 「この鍵を使う」 warning
  counts the members whose call would stop without a choice — the server's `usableBy` weighed by `decideCompanyKey` —
  and says nothing when there are none; it says a member's own key is used only where the core falls back to it
  (会社優先 and `unsettled`; a call narrowed to two or more 全社 keys is `not-chosen` and stops even with an own key)
  (`admin/tests/key-broker.test.tsx`).
  **Only who manages keys widens who may use one** (owner / admin; Codex review 2026-12-12): a department manager may
  not add people to a department named in any company key's `memberDepartmentIds` (any status; 403
  `KEY_USERS_OWNER_ONLY`, `task-settings.ts` `addHeldBack` via `keyBroker.departmentGivesKeys`, as `READERS_OWNER_ONLY`
  for read-restricted places — the same check for a department's list and the 所属 dialog, `tasks.md`); taking people
  off stays theirs. The admin's key page shows each key's people by name, 所属 and group, and 「今使える人」 says who is
  there 「所属で」 / 「グループで」 (`usableBy[].via`; `describePeople`, `KEY_USER_VIA` in `admin/src/lib/key-broker.ts`). Groups and invitations' 所属 are owner / admin already.
  **The relay decides again right before it forwards** (after the body and the key were read): `validate` again, the
  same key id, the company not stopped, and the key's limits **as they are now** (`limits` in `broker-relay.ts`:
  destinations and the same host, path prefixes, the plugin's connection, read-only, models, daily caps) — a member taken
  off, a token revoked, a key stopped, another key now theirs, or limits narrowed meanwhile sends nothing. A streamed (non-JSON) body is checked before it starts, not during it.
  Test: `server/tests/integration/broker-access-changes.test.ts`, `admin/tests/key-broker.test.tsx` — mutation-checked.
  Ids are checked: departments and groups of the company only. An audience without `allDepartments` (K2 rows) is
  converted by `upgradeBrokerAudience` as before. `usableBy` (「今使える人」) lists step ①, `via` `person` / `everyone` /
  `department` / `group` (the admin shows it as text; it never branched on `via`).
  **Contract for the admin page** (someone else's): send `memberDepartmentIds?: string[]` and `groupIds?: string[]` in
  `audience` on `POST /broker/keys` and `PATCH /broker/keys/:keyId`; read them back in `keys[].audience`; the group
  picker reads the company's groups from the existing groups API; show 使える仕事 as 「複数の鍵があるときの目安」.
- Admin page 「API キー」 (`admin/src/app/companies/[id]/advanced/ai-safety/keys/page.tsx`, 「詳しい設定 › AI の安全」,
  owners/admins): company keys and members' own keys (last 4, destinations, 使える仕事 (step ②'s clue)
  and 使える人 (step ①), caps,
  「非公開の内容を送ってよい」, status, 「今使える人」), register / edit settings / replace /
  stop・resume / delete, the members' own-key switch, per service the one switch
  「メンバーが自分の鍵を使ってよい」 (services with a known destination; `setOwnKeys`, the hosts
  shown, the detailed 種類・決め方・自分の鍵の送り先 behind 「詳しい設定」, open at once only for a
  service without a known destination), a generic service's optional 「鍵を確かめる住所」, a toast
  saying how a saved key's check went (`CHECK_RESULT_TEXT`; a refused key: 「…保存していません」),
  the history (with each create / replace's check). The value is a password field sent once in the POST (or the replace PUT); editing
  never sends it. Without a KEK the page explains why and offers no registration
  (`BROKER_OFF_TEXT`). Words and draft parsing: `admin/src/lib/key-broker.ts`.

- **One switch per service** 「メンバーが自分の鍵を使ってよい」 (owner, 2026-10-31):
  `PUT /broker/services/:service/own-keys { allowed }` for a service whose destination is known
  (built-in: its hosts; generic: its one host) sets the rule and the own-key hosts together
  (`ownKeysSwitchSetting`, shared/core): on → own keys may go to exactly those hosts and
  「会社の鍵だけ」 becomes 会社優先 (a company key the member may use still wins; 「自分の鍵だけ」 and
  会社優先 stay); off → no own-key hosts and 「会社の鍵だけ」 (registered own keys stay, unused). A
  service with keys only (no known host) → 400 `HOSTS_REQUIRED`: its hosts are typed in
  `PUT /broker/services/:service`. History action `service`, like the detailed form.

- **A built-in service's key goes only to that service's hosts** (2026-11-01, after staging saved
  a HubSpot key with Gemini's host through the admin form): `builtinHostsOutside` /
  `builtinHostsMessage` (shared/core). `POST /broker/keys`, `PATCH /broker/keys/:keyId`
  (destinations) and `PUT /broker/services/:service` (`ownKeyHosts`) refuse other hosts: 400
  `{ code: 'HOSTS_NOT_FOR_SERVICE' }` 「HubSpot の鍵は api.hubapi.com にだけ送れます。…」 (hosts
  only, never a key). A proxy in front of a provider is a generic service (K9), not a built-in
  key with another host. A key saved before this rule is **never used by the relay** (403
  `ACB_DESTINATION_NOT_ALLOWED` 「この <サービス> の鍵は送り先の設定が正しくないため使えません。…」,
  nothing sent; the connector plugin already refuses it as `key-destination`); the admin page marks
  its row (`misdirectedKeyText`) and 「設定を変更」 → 保存 rewrites its hosts to the service's.
  In the key form the hosts of a built-in or generic service are read-only and derived from the
  service the form names now — also a built-in name typed under 「その他」, the path that kept
  Gemini's host (the form starts on the first service, Gemini, and only the list's change event
  used to reset the hosts). Tests: `tests/integration/key-broker.test.ts` 「a built-in service's
  key may name only that service's hosts」, `broker-relay.test.ts` 「a built-in key saved with
  another service's host … is never used」, `admin/tests/key-broker.test.tsx` (その他 + hubspot,
  list choice, the marked row and its edit) — each mutation-checked.

## Checking a key when it is saved (owner, 2026-10-31)

`services/broker-key-check.ts`, called by `keyBroker.create` / `replaceSecret` and
`ownBrokerKeys.save` after the KEK check and before `vault.seal`: **one GET without a body** to
the service's fixed host, the key in the service's own header only, through the relay's
`UpstreamClient` (https, the connection to the checked address, private addresses refused unless
in `internalHosts`, 10 s). Built-in: `BrokerServiceInfo.check` — Gemini `GET /v1beta/models`,
OpenAI `GET /v1/models`, Anthropic `GET /v1/models` + `anthropic-version: 2023-06-01`, HubSpot
`GET /crm/objects/2026-03/deals` (HubSpot's dated API; the design's v3 path is unsupported from
2027-09) — on the built-in host, and only when the key's destinations include it (else `not-checkable`, nothing
sent — only a key saved before built-in keys were held to their hosts). Generic (K9): the definition's optional `checkPath` (a plain path, no query, put after
`basePath`); none → `not-checkable`. Only the status is read (the body is drained and dropped).
Result (`BrokerKeyCheckResult`): 2xx → `valid`; the service's `rejected` statuses (Gemini 400 /
401 / 403 — its answer to an invalid key is 400 API_KEY_INVALID; OpenAI and Anthropic 401 only,
since a restricted OpenAI project key may lack the models permission and still chat; HubSpot
401; generic 401 / 403) → **`rejected`: not saved**, 400 `{ code: 'KEY_REJECTED' }` (a replaced key stays
the old one, no history row); a network failure → `unreachable`; the service's `limited`
statuses (HubSpot 403: a service key without `crm.objects.deals.read`) → `limited`
「鍵は使えますが、権限が足りないかもしれません…」; anything else → `unconfirmed`; all saved. The answer of the save carries `check: { service, result }`
(`BrokerView.check`, `MyBrokerKeys.check`) and the history's create / replace detail `check`.
Logged: `[broker] key check <service>: <result or failure> (status n)`, never the key.
`BROKER_KEY_CHECK=off` (`lib/config.ts`, compose; the server tests' `tests/setup.ts`) saves
without a check and answers no `check`. The words say no more than validity:
「鍵が有効なことを確かめました」 / 「この鍵は使えませんでした（発行元の画面で確かめてください）」 /
「確かめられませんでした（通信できません）」 / 「鍵は使えますが、権限が足りないかもしれません…」 /
「この鍵は、実際に使うまで確かめられません」 (an older app shows no sentence for `limited`).

## Short-lived tokens (K3)

`services/broker-tokens.ts`, routes in `routes/key-broker.ts` (any member, the desktop app):

- `POST /me/broker-tokens` `{ conversationId (1–200), services? (≤ 20 names; omitted = the
  company's services (`broker_services`), the services of company keys and of the member's own keys,
  and the person relays offered — never a service known only from another member's own key, audit 19,
  2026-12-13: a named one answers `unknown-service` as one that exists nowhere; test
  `tests/integration/broker-tokens.test.ts` 「another member's own key…」), department? (the chat's active department folder), ttlMinutes? }` →
  `BrokerTokenIssued` `{ enabled, token, tokenId, expiresAt, services: [{ service, source }],
  unavailable: [{ service, reason: no-key | unknown-service }] }`. The token is
  `acb_tok_` + 64 hex (256 random bits, `IdGenerator.newToken`); **only its sha256 is stored**
  (`broker_tokens.token_hash`, `TokenDigest` port, `adapters/system.ts`); the value is answered
  once (`Cache-Control: no-store`) and never logged. No usable service → `token: null`; no KEK →
  `{ enabled: false, token: null }` (200, not an error). Lifetime `BROKER_TOKEN_TTL_MINUTES`
  (`lib/config.ts`, compose, default 30, clamped 15–60); the app may ask for less, never under 15.
  At most `BROKER_TOKENS_PER_MEMBER` (50) live tokens per member and company → 429
  `TOO_MANY_TOKENS`. Expired tokens are deleted a day after expiry (on issue).
- `DELETE /me/broker-tokens/:tokenId`: the member's own token only (another's → 404).
- Every live token of a company is revoked by 「すべての鍵を止める」 (`keyBroker.stopAll`, below).
- **`validate(token, service)` (for K4)** → `{ ok, grant }` or a reason (`broker-off`,
  `malformed`, `unknown`, `revoked`, `expired`, `not-member`, `service-not-granted`, `no-key`).
  It **re-decides the key on every call** (`resolveKey`: the service's rule, an active company
  key the member may use now (step ①, the token's department as step ②'s clue), or their own active key while own keys are allowed and its hosts
  are still in the service's `ownKeyHosts`), so disabling a key, changing who may use it, the
  rule, or removing the member stops the token at once. The grant names the key, its
  destinations, caps and 「非公開」 flag; the relay then calls `vault.reveal(companyId, keyId)`.
  **Several company keys the member may use** (see "Which company key a service uses" below):
  the one a connector plugin's connection uses for the service (`connectionKeyId`, from
  `plugins.connectionKeyId`: the managed install's `keyId`), else the key the admin chose, else
  none (`key-not-chosen`) — never the first registered. So the relay and the connector send the
  same key. Staging,
  2026-11-01: 検証A社 had an older practice key (`pat-fake-…`, 全社・全員) and the real key the
  connection uses; the relay took the older one and the real HubSpot answered every call with 400
  「Invalid request」 (its answer to a malformed `pat-` key) while the connector worked. Test:
  `tests/integration/plugins.test.ts` 「the relay uses the key of the connection」 (mutation-checked).

## Which company key a service uses (owner, 2026-11-01)

Staging had two active HubSpot company keys and the relay took the first registered one (fixed
for plugins in #354). Owner decision: when a company has several company keys for one service,
the admin chooses 「このサービスは、この鍵を使う」.

- `PUT /broker/services/:service/default-key { keyId | null }` (owner/admin; `setDefaultKey`,
  stored as `broker_services.default_key_id`, additive column in `migrateBrokerSettings`; history
  action `default-key` with the key's name and last 4 only). Only an active company key of this
  company and this service: another company's key, an own key, another service's key or an
  unknown id → 404 (the same answer); a stopped key → 400 `KEY_STOPPED`. The view's service
  carries `defaultKeyId` (only while it names an active company key of the service).
- **Stopping (also 「すべての鍵を止める」) or deleting the chosen key clears the choice**
  (`forgetChoiceOf`, history `default-key` with `because: stopped | deleted`); resuming does not
  bring it back. Another key is never picked silently.
- **Deciding** (`broker-tokens.ts` `companyKey` → `decideCompanyKey`): the candidates are the service's company keys
  the member may use (step ①), **stopped ones included** (so stopping the chosen key cannot hand over another), narrowed
  by the work clue (step ②, above). One candidate → it (stopped → `key-stopped` as before). Several → the connector
  plugin's connection key if active, else the chosen key if it is an active candidate, else `key-not-chosen`; none of
  them active → `key-stopped`. A company splitting keys by department's work needs no choice when the app sends the
  department: the clue leaves one.
- `key-not-chosen`: token issue still grants the service (source `company`, so released apps
  put the token, not the 「自分の鍵」 placeholder); the relay answers 403 `ACB_KEY_NOT_CHOSEN`
  「<サービス> の会社の鍵が複数あり、どれを使うか管理者がまだ選んでいません。…」 **without** the
  `[ACB_NO_KEY:…]` marker (an own key is not the fix), recorded as guard-denied
  `key-not-available`. Behaviour change on deploy: a company with two active company keys for a
  service that the same member may use and no plugin connection gets this answer until an admin
  chooses (before: the first registered key).
- Admin page: in 「会社の鍵」, for each service with two or more company keys, a select
  「<サービス> は、この鍵を使う」 (active keys by name and last 4; 「選んでいない」) and, while
  nothing is chosen, 「どの鍵を使うか選んでください。…」 (`keyChoices`, `KEY_CHOICE_HELP`,
  `admin/src/lib/key-broker.ts`). A service with one key shows nothing.
- Tests: `tests/integration/broker-key-choice.test.ts` (owner/admin only; only this company's
  active key of the service; none chosen → refused, not the first registered; the chosen key is
  the one sent upstream; stopped / deleted chosen key → not chosen, stop-all → the old token revoked, a new one `unavailable: stopped`;
  cross-company; no key value in any answer or table — the decision and the clearing are
  mutation-checked), `admin/tests/key-broker.test.tsx` (only `{ keyId }` sent, stopped keys not
  offered, one key → no choice), permission matrix row.

## The relay (K4)

`/api/broker/<service>/<upstream path>` (`routes/broker-relay.ts` → `services/broker-relay.ts`
→ port `UpstreamClient` ← `adapters/upstream-https.ts`), for the built-in services (gemini,
openai, anthropic) and the company's generic services (K9, below). No ACB session: the token is
the sign-in.

1. **Token first**: from `Authorization: Bearer`, `x-api-key`, `x-goog-api-key` or `?key=`;
   none → 401 `ACB_NO_TOKEN` (whatever the path). **Anything that is not an `acb_tok_` token →
   401 `ACB_REAL_KEY_REFUSED`, never forwarded** (a script with a hard-coded key). Unknown service
   → 404. `validate(token, service)` refusals → 401 `ACB_TOKEN_INVALID` / 403 `ACB_NOT_MEMBER` /
   403 `ACB_NO_KEY` (「この作業には <サービス> の鍵が必要です。管理者に頼むか、設定の『Claude・Gemini などの鍵』から
   登録してください。 [ACB_NO_KEY:<service>]」, `brokerNoKeyMessage`; the marker names the service
   only and is what the app's chat turns into a 「自分の鍵」 card, `findBrokerNoKeyServices`) /
   403 `ACB_KEY_NOT_CHOSEN` (several company keys, none chosen: above) / 503
   `ACB_BROKER_OFF`. Error bodies are
   `{ type: 'error', error: { type, code, status, message } }` (read by all three SDKs).
2. **Destinations**: a built-in key naming any host outside its service's → 403
   `ACB_DESTINATION_NOT_ALLOWED`, nothing sent (above); the host is the built-in host when the
   key allows it, else the key's first host. The raw path must start with `/`, have no `//`, `\`, `%2f`, `%5c`, `%00`, control
   characters or `.`/`..` segments (400 `ACB_BAD_PATH`); the URL parser has already resolved
   `%2e%2e`. Key path prefixes and models are enforced (403 `ACB_DESTINATION_NOT_ALLOWED`); the
   model comes from the path (`/models/<m>`, Gemini) or the JSON body's `model`.
3. **Body**: JSON is read (≤ 32 MB) for the model check (and K5's record); anything else
   streams. A key that names its models never forwards a body whose model it cannot read (audit
   2026-12-05 中6): a body with a `content-encoding` other than identity, or JSON that does not
   parse, → 403 `ACB_DESTINATION_NOT_ALLOWED` 「…送る内容を読めないため確かめられません（圧縮しない JSON で
   送ってください）。」, nothing sent; a body sent as another content type (or none) whose first byte is
   `{` / `[` is read as JSON (`startsLikeJson`). Not refused: an empty body, and a Gemini resumable
   upload's chunk (`/upload/…?upload_id=`, `geminiUploadId`: the file's own bytes, streamed unread). A key without models streams as
   before. Not covered: a multipart form's `model` field (OpenAI audio / files) streams unread. Test:
   `broker-relay.test.ts` 「a key that names its models never forwards a body whose model it cannot read」.
   **A streamed call counts its tokens** (audit 中7, owner 2026-12-14): a POST to a path whose stream tells
   the usage only when asked (`BrokerServiceInfo.usageOnRequest`, `brokerCountsStreamUsage`: OpenAI
   `/v1/chat/completions`, `/v1/completions`) is read whatever its type (any key), and a body with
   `"stream": true` gets `stream_options.include_usage: true` (`askingStreamUsage`: put first in the
   object, the rest of the text as sent — no number is read and written again, so an int64 `seed` keeps its
   digits; the content-length follows). A stream whose own `stream_options` do not say `include_usage: true`
   → 403 「使った量を数えるため、stream_options を付けるときは include_usage を true にして送ってください。」,
   nothing sent (never written again: a second copy of the field could say false, and re-serialising would
   round long numbers; the SDKs add no `stream_options` by themselves). Such a body the relay cannot read (compressed, not JSON) → 403
   `ACB_DESTINATION_NOT_ALLOWED` 「送る内容を読めないため、使った量を数えられません…」, nothing sent. The
   script then also receives OpenAI's usage chunk (a last chunk with `choices: []`; the SDKs read it, a
   hand-written loop over `choices[0]` must skip it). A stream cut
   before that chunk counts its request but no tokens (OpenAI sends no usage then). The Responses API
   (`/v1/responses`) reports its usage unasked and is not touched; Gemini and Anthropic streams always carry
   it. Test: `broker-relay-stream-usage.test.ts` (mutation-checked: the path list, the content-length, the
   refusals, the rewrite of given options, reading a body whatever its type). `BROKER_MAX_REQUEST_MB` (default 100) → 413 `ACB_TOO_LARGE` (declared or counted).
4. **Key swap**: `vault.reveal` → only the service's `credential` header
   (`BrokerServiceInfo.credential`: gemini `x-goog-api-key`, openai `Authorization: Bearer`,
   anthropic `x-api-key`). Dropped upstream: every credential header, `?key=`, cookies,
   `x-forwarded-*`, `forwarded`, `via`, `x-acb-*`, origin, referer, hop-by-hop;
   `accept-encoding: identity` (K5 reads usage).
5. **Way out** (`adapters/upstream-https.ts`): DNS once; **any** answer in a private / internal
   range (`lib/net-ranges.ts`: loopback, RFC 1918, 100.64/10, link-local incl.
   169.254.169.254, ULA, multicast, documentation, reserved; IPv4 inside mapped / NAT64 / 6to4
   IPv6) → 403 `ACB_PRIVATE_ADDRESS` before connecting, unless the host is in the company's
   **`internalHosts`** exception (`PUT /broker/settings { internalHosts }`, exact names, recorded
   in the history; each use logs `[broker] … allowed by the company's exception`). The connection
   goes to the checked address (no DNS-rebinding window), TLS verified against the host name,
   `BROKER_UPSTREAM_TIMEOUT_SECONDS` (600) for the headers. Failures → 502 / 504.
   **A User-Agent on every request** (`withUserAgent`, `ACB_USER_AGENT` = `AICompanyBuilder/1.0`):
   added when the caller set none (any case of the name), so the relay, the key check, the
   plugin connector, the Google / Slack clients and the practice way out
   (`adapters/upstream-practice.ts`) all send one. Node's `https.request` sends none, and a
   load balancer in front of a connector's API (`awselb/2.0`, staging 2026-11-06) answered every
   such request 403 with an HTML page. The value names the product only — never a company,
   member, key or host. **The relay forwards a script's own `user-agent` as it was** (it never
   dropped it), so the adapter adds ACB's only when the script sent none. Test:
   `broker-relay-https.test.ts` 「names ACB as the client…」 and the route's script agent
   (mutation-checked: the default, the case-insensitive check, the relay's forwarding).
6. **Answer**: streamed as is. Redirects are never followed: a `Location` /
   `x-goog-upload-url` / `content-location` to one of the key's hosts is rewritten to
   `<PUBLIC_URL>/api/broker/<service>/…` (without `key=`); a redirect elsewhere → 502
   `ACB_REDIRECT_REFUSED`. Gemini resumable uploads: the relay remembers which token started an
   `upload_id` (memory, 1 h) so chunks sent without a key header continue. Headers holding the
   key are dropped; error bodies (≥ 400, ≤ 1 MB) have the key and the token replaced by
   `[hidden]`. `set-cookie`, `alt-svc` and hop-by-hop headers are dropped.
- WebSocket (Gemini Live, OpenAI Realtime) is not relayed in stage 1.

## A person relay: Google with the member's own permission (2026-11-04)

`/api/broker/google/…` is not a keyed service: `BrokerRelayDeps.personRelays('google')` hands the
call (after the token, as `brokerTokens.holder` — live, a member, `google` in the token — and the
company's AI stop) to `services/google-relay.ts`, which calls Google with that member's own OAuth
grant (`google-connector.md` "The relay": Sheets, and Docs since 2026-11-24). No key is resolved, revealed or sent; nothing of this
file's key swap, destinations, caps or redirects applies. Token issue grants `google` (source
`user`) while the company offers it (`personRelaysOffered`), so the app's K6 sets
`ACB_GOOGLE_API_KEY` / `ACB_GOOGLE_BASE_URL` (`<origin>/api/broker/google`); not offered →
`unknown-service` (nothing set). `PERSON_RELAY_SERVICES` (`shared/core/key-broker.ts`) reserves the
name: no company key (400 `SERVICE_RESERVED`), no generic service id. The call is recorded by the
relay's usual `agent_events` line, with `operation`.

## HubSpot and the read-only relay (milestone 3, P3)

- **`hubspot` is a built-in service** (`shared/core/key-broker.ts`): host `api.hubapi.com`,
  `Authorization: Bearer <service key>` (HubSpot's service keys, `pat-…`), category `system` (a
  company key; rule 「会社の鍵だけ」 by default). Milestone 3 uses only the **company key**: the
  plugin's connector (P5) reads it with `vault.reveal` like the relay. HubSpot has no SDK
  variables, so scripts get only `ACB_HUBSPOT_API_KEY` / `ACB_HUBSPOT_BASE_URL` (K6).
- **Read-only switch** (per company and service, `broker_services.read_only` + `read_only_set`,
  additive columns in `migrateBrokerSettings`): `PUT /broker/services/:service/read-only { readOnly }`
  (owner/admin; built-in or registered generic services, else 404; history action `read-only`;
  the view's service carries `readOnly`). While on, the relay forwards only `GET` / `HEAD` and the
  POST paths the built-in service names as reads (`readOnlyPosts`: HubSpot's search,
  `/crm/v3/objects/<object>/search` and `/crm/objects/<YYYY-MM>/<object>/search`;
  `brokerRelayReadOnlyAllows`), and refuses any request with a method-override header
  (`x-http-method-override`, `x-http-method`, `x-method-override`): 403 `ACB_READ_ONLY`
  「<サービス> は、ここからは読むだけです…」, nothing sent, recorded as guard-denied
  `destination-not-allowed`. Checked after the destination (the URL parser has resolved `..`
  first). A service a connector plugin manages is stricter still and checked first (no writes at
  all, declared searches only, reads only for members in the connection's **read scope** — an
  admin's list of departments / members, empty = nobody —, each read logged with the connection
  and the path as a pattern; the switch cannot be turned off: `plugins.md` "The relay and a
  managed connection"). **Turned on for the plugin's
  service when a company turns a plugin on** (P4,
  `services/plugins.ts` `setEnabled`; owner 0.21: writes to HubSpot go only through the plugin's typed operations, which never pass
  through the relay). Test: `tests/integration/broker-relay.test.ts` 「read-only switch」
  (mutation-checked: the guard, the method-override check, the POST allow-list).
- **Read-only by default** (audit B-M6, 2026-11-05): a service nobody chose for (`read_only_set`
  0, the port's `readOnly: null`) reads only — HubSpot with a key but no plugin, and any generic
  service a company registers — **except an AI model's API** (`modelApi` on Gemini / OpenAI /
  Anthropic in `BUILTIN_BROKER_SERVICES`: their POSTs are the model calls;
  `brokerRelayReadOnlyByDefault`). Writes pass only after an owner/admin turns the switch off (a
  plugin-managed service never). The view's `readOnly` is the effective value. Migration (owner: harden without
  breaking today's work — div's `anken-sync` writes HubSpot through the relay, `plugins.md`): what a
  company already used keeps working as the company's choice — a row that was read-only, a generic
  service, a service with a key registered at migration time (a row is added for a built-in one) —
  and a key registered from then on reads only until an admin allows writes. Visible cost: an admin
  registering a generic AI gateway turns 読むだけ off for it. Tests:
  `broker-relay.test.ts` "by default (a key, no plugin, nobody chose) …" (mutation-checked),
  `broker-read-only-default.test.ts` (the default, the migration), `broker-relay-generic.test.ts`,
  `plugins.test.ts` "before the plugin was ever on, the relay only reads …".
- **Practice HubSpot (staging only)**: `lib/config.ts` `practiceUpstreamsFrom` /
  `PRACTICE_UPSTREAMS` — `ACB_FAKE_HUBSPOT_URL` (`http(s)://127.0.0.1 | [::1] | localhost |
  host.docker.internal[:port]`, nothing more) takes effect only with `ACB_ALLOW_FAKE_UPSTREAMS=1`,
  `NODE_ENV` not `production` and `PUBLIC_URL` (default `http://localhost:3001`) on this machine;
  otherwise `ignored` with the reason in the startup log. **Per service**: each variable
  redirects only its own service (`ACB_FAKE_GOOGLE_URL` the Google connection's hosts,
  `google-connector.md`), so the practice Google alone leaves HubSpot real — its keys need no
  `pat-fake-` prefix and go out the real way (test 「per service: the practice Google alone leaves
  HubSpot real」). **Server-wide, never per company** (a
  company that could move a service's destination could send its key elsewhere). On:
  `adapters/upstream-practice.ts` wraps the way out (`composition.ts`) so connections for
  `api.hubapi.com` — the key check and the relay — go to the practice server (plain HTTP allowed
  for that one target, no address check); the request still names `api.hubapi.com`, so
  destinations and redirect rules are unchanged; every other host goes out as before. The
  startup log says `Key broker: 練習用の HubSpot につながっています — …`, the view's service
  carries `practice: true` and the admin page shows 「練習用の HubSpot につながっています」. The
  production compose file passes neither variable (`deployment.md`). **No real secret on the
  practice copy** (review §5.8): while on, only practice keys (`pat-fake-…`) can be registered
  for the redirected service (400 `REAL_KEY_ON_PRACTICE`, company and own keys), and the practice
  way out refuses to send any other credential (`plugins.md` "Connections"). Test:
  `tests/integration/broker-practice-upstream.test.ts` (production, no / wrong marker, public
  URL, a target off this machine, with a path or a user → the real way out; on → check and relay
  reach the practice server, other services do not; each gate mutation-checked).

## Generic services (K9): a header-type API without code

An owner/admin registers a service by its destination and how the key travels; scripts then
call `/api/broker/<id>/…` with the token like a built-in one. Owner decision left open,
conservative default implemented: **only owners/admins** register, change or remove one
(department managers cannot; no per-department definitions — the key's two dials still decide
who uses it).

- `PUT /broker/relay-services/:service { label, baseUrl, header, format?, category?, checkPath? }`
  (`checkPath`: the optional read-only GET that checks a key when it is saved, above),
  `DELETE /broker/relay-services/:service` (`services/key-broker.ts`
  `setRelayService` / `deleteRelayService`, history action `relay-service` with the definition
  before / after). Stored as `broker_services.relay` (JSON `BrokerRelayDefinition` { label, host,
  basePath, header, format }; additive column, `migrateBrokerSettings`); category / rule /
  own-key hosts are the same row (`PUT /broker/services/:service`). The view's service carries
  `relay` and `defaultHosts: [host]`.
- A contract-3 connector's service is never one, by service id or by host: 409 `SERVICE_CLOSED_TO_RELAY`; a generic service already
  there for it is refused at relay time, 403 `ACB_CLOSED_TO_RELAY` (`plugins.md` "Contract 3").
- Rules (`shared/core/key-broker.ts`): id `isValidRelayServiceId` — `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`,
  2–32, never a built-in name, no `_` (so `ACB_<ID>_*` with `-` → `_` is one name per service);
  `parseRelayBaseUrl` — `https://` only, port 443 only, no user / query / fragment, the host by
  the destination rules (exact name: no IP, `localhost`, `.local`, `.internal`, wildcard), a
  plain base path (no `%`, `..`, `//`); `normalizeRelayHeaderName` — a token-character name, not
  host / connection / te / trailer / transfer-encoding / upgrade / expect / cookie / set-cookie /
  forwarded / via / x-real-ip / origin / referer / accept / accept-encoding / user-agent / range /
  location / date nor `proxy-*`, `content-*`, `x-forwarded-*`, `x-acb-*`, `sec-*`,
  `access-control-*`; `normalizeRelayFormat` — printable ASCII with `{key}` exactly once
  (`Bearer {key}`, `Token token={key}`, `{key}`). A stored definition that no longer passes
  (`readBrokerRelayDefinition`) is not used.
- **The host is fixed at registration**: every key for the service (company keys, and own keys
  through `ownKeyHosts`) may name only that host (400 otherwise); the relay sends only there,
  with `basePath` put before the client's path (key path prefixes compare against the client's
  path); the host cannot change, nor the service be removed, while any key for it exists (409
  `SERVICE_HAS_KEYS`); a definition for a name that already has keys elsewhere is refused the
  same way. Redirects / `content-location` are rewritten only for that host and under the base
  path (which is stripped); anything else → 502 `ACB_REDIRECT_REFUSED`.
- **The token**: the company is not known before the token, so for a non-built-in service a
  credential header (`Authorization`, `x-api-key`, `x-goog-api-key`) holding exactly one token
  counts as it (`Token token=acb_tok_…`), and with none there, the one token-shaped value in any
  header. After validation, the service's own header must carry that token in its format or be
  absent, else 401 `ACB_REAL_KEY_REFUSED` (nothing sent). A non-built-in name that is not one of
  the company's generic services → 404 `ACB_UNKNOWN_SERVICE` (also with a valid token).
- **Never upstream**: the client's copy of the configured header, any header whose value
  contains the token, any query parameter containing it (a path containing it → 400
  `ACB_BAD_PATH`), plus everything the built-in relay drops. The key goes only in the configured
  header (`relayCredentialValue`); response headers holding the key or the token are dropped,
  error bodies have both `[hidden]`.
- Admin page: card 「登録したサービス」 (`admin/src/components/key-broker/relay-services.tsx`):
  register / change (label, ベース URL, 鍵の渡し方: `Authorization: Bearer` / `X-API-Key` / その他
  = header + `{key}` format, 種類 for a new one) / delete (disabled while keys exist), with the
  script variable names (`brokerServiceEnvNames`); drafts checked by `relayDraftErrors`
  (`admin/src/lib/key-broker.ts`, the core's rules, Japanese sentences). In the key form a
  generic service's host is read-only and the POST carries only that host. History lines for
  `relay-service` in `brokerChangeLines`.
- Records (`broker:<id>`), stop, caps, private-address refusal with the `internalHosts`
  exception, size / time limits and log redaction are the built-in relay's. Token counts are not
  read from a generic service's answers (`UsageScanner` is for the AI providers), so only request
  caps bite.

## Record, stop and caps (K5)

- **One `agent_events` row per call** once its answer has ended (`relay()` wraps the stream;
  `agentEvents.recordServerEvent`): category `broker`, agent `script`, tool `broker:<service>`,
  the token's member, conversation and department, `model`, and target
  `{ kind: 'broker', service, host, path (no query, ≤ 200), model, status, bytesIn, bytesOut,
  tokensIn, tokensOut, source: company | user }`; outcome ok / error / unfinished (client gone).
  Never a body, header, key or token. Calls refused before a token is known (no / bad token, real
  key sent) have no company and are not recorded. Refusals after it: `ACB_NO_KEY` → guard-denied
  `key-not-available`; path / model / redirect → `destination-not-allowed`; internal address →
  `internal-address`; caps → `over-cap`; stopped key → decision `stopped`. **Apps cannot send
  these**: `parseAgentToolEvent` rejects category `broker`, agent `script` and target `broker`
  (`SERVER_ONLY_CATEGORIES`). Tokens come from the answer as it streams (`UsageScanner`: Gemini
  `usageMetadata` incl. thoughts, OpenAI `usage`, Anthropic `usage`; running totals → largest
  value; a field split across chunks is still read) — this is why the relay asks upstream for
  `accept-encoding: identity`.
- **Stop (M2's 「鍵」 unit, server-side, immediate)**: a stopped key (`status: disabled`) that would
  have applied (no other key to fall back to) → `validate` reason `key-stopped` → 403
  `ACB_STOPPED` 「管理者が <サービス> の鍵を止めています。…」, recorded as `stopped`; token issue
  reports `unavailable: stopped`. `POST /broker/stop-all` (owner/admin; admin button
  「すべての鍵を止める」 with a confirmation, on 「AI を止める」 only — one place, 管理画面の見直し 2-4; the API キー page links there) disables every active key, company and own, each in
  the history; resuming is per key. It also stops every member's **OAuth permission (Google, every provider)** in the
  company at once (`onStopAll` → `memberOAuth.stopAll`: grants `stopped`, the sealed refresh
  tokens cleared, revoked at the provider in the background); a member resumes with 「Google で許可」
  (`member-oauth.md`, `google-connector.md`). **It also revokes every live relay token of the company**
  (`brokerTokens.revokeAll(company, null)` in the same transaction as the keys — all or nothing —, owner decision 2026-12-14, audit 中9: a token issued before the stop must
  not work again once a key is resumed). Accepted cost: a running AI now gets 401 `ACB_TOKEN_INVALID`
  「ACB の通行証の期限が切れたか…新しい相談でもう一度お試しください。」 instead of 「…止めています」 (before, tokens
  were kept for that sentence), and the app keeps handing a consultation its revoked token until it nears expiry, so
  after resuming a new consultation works (the confirmation and 管理者の手引き 14 say so). A single key's stop
  revokes nothing (its AI gets 「止めています」). Tests: `broker-records.test.ts` 「the emergency stop … revokes live
  tokens」, `broker-relay-generic.test.ts`, `broker-key-choice.test.ts` (mutation-checked).
  A company-wide stop of the whole AI (M2, `agent-stop.md`) also refuses every relay call with
  `ACB_STOPPED` 「管理者が AI の利用を一時停止しています。…」 until it is released.
- **Daily caps** (the key's `caps`): `broker_usage` (company, key, member, day: requests,
  tokens); the day is `BROKER_DAY_UTC_OFFSET_MINUTES` (default 540 = Japan, `brokerDayOf`). Before
  forwarding: total or member requests / tokens at or over a cap → 429 `ACB_OVER_CAP`
  「<サービス> の鍵の、今日の上限に達しました。…」, recorded `over-cap`; else one request is counted
  and the answer's tokens are added when it ends (so a call already running may pass a token
  cap once). Kept 40 days. The admin page shows 「今日の利用」 per key (`usageToday`, 「今日の上限
  に達しました」 at a total cap). No money caps in stage 1 (owner): providers' budget alerts.
- Logs: never a header, body, key or token; the request log prints no URL or query at all, so
  no `?key=` token (`lib/request-log.ts`, `tests/integration/request-log.test.ts`).

## The app (K6): tokens into the AI's environment

- `client/electron/services/broker-token-store.ts` (created in `features/broker/wire.ts`, cleared on sign-out):
  `POST /me/broker-tokens` with the session, one token per (company, consultation,
  department), memory only, never logged or sent to the renderer; reused until
  less than 10 minutes (`REFRESH_MARGIN_MS`) are left, then replaced; kept per sign-in (`accountKey`) and asked with the
  cookies of the sign-in it was asked under — an answer after a sign-out or another sign-in is used by nobody
  (`electron/account-scope.ts`, security review 2026-12-13 #14) — every chat turn asks
  (`ChatServerConfig.getBrokerEnv`, `features/chat/server-config.ts`), so a turn starts with a
  token that outlives it. Offline / refused / an older server (404) → no broker variables that
  turn (logged without the token); 3 s budget.
- `client/shared/broker-env.ts` `brokerEnv(serverUrl, issued, reservedServices)`: per service
  the token goes where its SDKs look for a key (gemini `GEMINI_API_KEY` and `GOOGLE_API_KEY` —
  google-genai prefers the latter —, openai `OPENAI_API_KEY`, anthropic `ANTHROPIC_API_KEY`) and
  the relay where they look for a base URL (`GOOGLE_GEMINI_BASE_URL` = `<origin>/api/broker/gemini`,
  `OPENAI_BASE_URL` = …`/openai/v1`, `ANTHROPIC_BASE_URL` = …`/anthropic`), plus always
  `ACB_<SERVICE>_API_KEY` / `ACB_<SERVICE>_BASE_URL` and `ACB_BROKER_URL`. Services the company
  has keys for but this member may not use here (`no-key` / `stopped`) get the placeholder
  `acb_tok_none` (`BROKER_NO_KEY_PLACEHOLDER`): the relay answers it with
  「この作業には <サービス> の鍵が必要です。管理者に頼むか、設定の『Claude・Gemini などの鍵』から登録してください。」
  without contacting anyone. Services nobody configured get nothing, so scripts keep their old
  behaviour until K7.
- **Generic services (K9)** have no SDK names: they get only `ACB_<SERVICE>_API_KEY` (the token)
  and `ACB_<SERVICE>_BASE_URL` (`<origin>/api/broker/<id>`; the relay adds the base path), the
  name from `brokerServiceEnvNames` (`shared/core`, `-` → `_`; the admin page shows the same
  names). A script sends the token in the service's header, in `Authorization: Bearer`, or in
  `x-api-key`. `isBrokerEnvName` treats **every** `ACB_*_API_KEY` / `ACB_*_BASE_URL` as a broker
  name (rule 0), so such a variable from the member's shell or pass-through list never reaches
  an AI process — the app does not know the company's services in advance.
- **The agent's own CLI never gets its vendor's standard variables** (registry
  `brokerReservedServices`: Claude Code `anthropic`, Codex `openai`): `ANTHROPIC_API_KEY` /
  `ANTHROPIC_BASE_URL` would switch the Claude Code CLI from the member's login to the company's
  key (and `OPENAI_*` Codex). Scripts in those chats use the `ACB_ANTHROPIC_*` / `ACB_OPENAI_*`
  names (K7 list).
- Where it goes: the chat's AI process (`turnEnv` on the turn request: Claude Code `env`, Codex's
  app-server, the API-key mode's commands) of a consultation a person is in. (Skills' web-app tools started from the app
  — `tools:start`, a `tool:<rel path>` token — were removed on 2026-12-13, owner decision: they ran a skill's code
  unasked with the shell's variables and a token, 12/5 audit High #7; plugins replace them.)
- **Unattended turns get no pass** (owner decision D3, 4b-4 memo §G-3): a turn with a step ceiling (`aiTurnStep` in
  `chat-server.ts` — a scheduled job's run, an automatic 「AI の番」, a business plugin's unattended step) never asks
  `getBrokerEnv` and gets no `turnEnv`, so its AI process has no broker token, placeholder or relay URL (the member's
  shell copies are removed as for any turn, `withoutBrokerEnv`). No one is there to see what a script would send or
  write through the relay; such a turn has no shell (Bash) tool either — at most its declared web or file tools, which cannot
  read the process environment — so this is the second wall. Consultations,
  including a person-started step's, keep their pass. Test: `client/tests/job-runs.test.ts` 「a job turn gets no
  broker variables」 (mutation-checked).
- `agents/agent-env.ts` rule 0: a broker variable passes to an AI process only with a value the
  app sets — an `acb_tok_` token, the placeholder, or a relay URL on the company server's origin
  (`configureAgentEnv({ serverUrl })`) — so a real key, or a base URL that would send the token
  elsewhere, from the member's shell or pass-through setting never does.
- The sandbox (「AI の囲い」) already allows the ACB server's host, so scripts reach the relay
  with nothing else allowed.

## A member's own keys (K8, 「自分の鍵」)

`services/own-broker-keys.ts`, routes in `routes/key-broker.ts` (any member, the desktop app):
`GET /me/broker-keys` → `MyBrokerKeys` (`shared/types/key-broker.ts`): `enabled`,
`memberKeysAllowed`, per service (built-in, configured, or with a key) its category and rule,
`ownKey` (`{ allowed, hosts }` or why not: `member-keys-off` / `company-only` / `no-destinations`),
the active company keys the member may use (step ①) with their work (step ②'s clue, department names),
and the member's own key (last 4, hosts, status — never the value).
`PUT /me/broker-keys/:service { secret, displayName? }` registers or replaces (one own key per
member and service; `secret` through `checkBrokerSecret` and `vault.seal` like an admin's);
check order: service name → body → service known (404) → own keys allowed (403
`{ code: 'OWN_KEY_NOT_ALLOWED', reason }`) → KEK (503 `BROKER_OFF`). Allowed = the members'
switch on, a rule other than 「会社の鍵だけ」, and at least one `ownKeyHosts`; the key's
destinations are those hosts (refreshed on replace). An admin's stop survives a replace (only an
admin resumes it). `DELETE /me/broker-keys/:service` always works (also with the switch off).
Every change writes `broker_history` with the member as `changedBy`; the admin page lists the
keys and the history. Tokens use the key through `resolveKey` (above).

App: Settings → 「Claude・Gemini などの鍵」 (the member's own keys; named so since UX stage 3, `client/src/features/settings/components/OwnKeysSection.tsx`,
`hooks/useOwnKeys.ts`, `own-keys.ts` = which key the AI will use, following
`chooseBrokerKeySource`; ports `OwnKeyReads` / `OwnKeyOutbound` in `features/settings/api.ts`).
Main: `electron/features/broker/ipc.ts` (`brokerKeys:list|save|delete`; the session cookie stays
in main). The pasted value crosses renderer → main → server once (PUT body), in a password field;
**main's answers are the server's view or a sentence built from status codes only**
(`client/shared/broker-keys.ts` `ownKeysErrorText`), so no server text that might quote the
request reaches the renderer, and nothing is logged but the method and status. After a save the
row says how the server's check went (`KEY_CHECK_TEXT`; `KEY_REJECTED` → 「この鍵は使えません
でした…保存していません。」). The page that used to be 「APIキー」 (the company folder's `.env` on
this computer) is now 「API キー・環境変数（この PC）」 under the folded 「詳しい設定」.

**「自分の鍵」 is the one place for keys (owner, 2026-10-31).**
- **From the chat**: when a reply has ended, `features/chat/relayNeeds.ts` (`brokerKeyNeedsOf`) finds the relay's
  `[ACB_NO_KEY:<service>]` markers in tool outputs / errors and the AI's text (service names only,
  ≤ 256 KB per part searched; a long output or a failed command's text reaches the renderer with its end kept,
  `chat-ui-and-history.md` "A long string keeps its head and its end") and `features/chat/components/MessageParts.tsx` shows one
  `features/chat/components/BrokerKeyNeededCard.tsx` per service: 「<サービス> の鍵がありません」,
  the member's state read from `GET /me/broker-keys` (`hooks/useOwnKeyService.ts`, port
  `OwnKeyStatusReads` in `features/chat/api.ts`) — may register → 「自分の鍵を登録する」 runs the
  command `settings.openOwnKey { service }` (`commands.md`; AppShell opens Settings → 自分の鍵 with
  that service shown, highlighted and its form open); not allowed / broker off → the reason and
  「管理者に…してもらってください」, no button (a real request to the admin comes with the push
  channel); a consultation's own window (no handler) → 「メインの画面の「設定 → 自分の鍵」から」. The
  card never shows what was printed around the marker. Tests:
  `src/features/chat/relayNeeds.test.ts`, `tests/ui/broker-key-card.spec.ts`.
- **The page** 「API キー・環境変数（この PC）」 (詳しい設定; the former 「APIキー（このPC）」 and 「環境変数（.env）」
  as one since UX stage 3) says it is for older app versions and special cases, recommending 「Claude・Gemini などの鍵」 (`features/settings/components/MoveEnvKeysCard.tsx`
  `LegacyKeysNote`), and offer 「この鍵をサーバーに移す」 for a built-in service's key in the `.env`
  (`ENV_KEY_SERVICES`: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`;
  only where the server would take an own key, `own-keys.ts` `envKeysToMove`; last 4 only).
  `brokerKeys:moveFromEnv(companyId, rootPath, name)` (main, `createEnvKeyMove`): main reads the
  value (never the renderer), sends it like `brokerKeys:save`, and **removes the name from the
  `.env` only after the server kept the key and only if the `.env` still holds that value**
  (refused / offline / a failed write → the `.env` as it was). The page explains the trade-off:
  scripts started from this app then get a token instead of the key (K6) and keep working;
  scripts run outside the app that read the `.env` lose the key. The app's own API-key store
  (「AI の接続」's Anthropic key, `config:setApiKey`) is not offered: the API-key chat mode calls
  Anthropic with it directly (and `ANTHROPIC_*` is reserved for the agent's own CLI), so moving it
  would break that mode. Test: `tests/ipc-app.test.ts` 「brokerKeys:moveFromEnv takes the key out of
  the .env only after the server kept it」.

## Tests

`tests/unit/local-secret-cipher.test.ts` (envelope, context, tampering, re-wrap keeps the
ciphertext), `tests/unit/broker-kek.test.ts` (which KEK files are refused; the generator never
overwrites or prints a KEK), `tests/unit/broker-vault.test.ts` (no table holds a value, the
listing carries no secret, a copied row does not open, rewrap, off without a KEK),
`tests/integration/key-broker.test.ts` (**no plaintext key in any answer, error, log line or
table** across every admin call, success and error; who may manage; the two dials and the K2
form's conversion; history;
503 without a KEK), `tests/integration/broker-tokens.test.ts` (tokens only for usable
services, the two steps (who may use it decides, the department is only a clue; a change of the people stops a live token),
rule / own key / switch, every validation refusal, TTL bounds, the per-member bound,
**no token or key value in any log line or table**), `tests/integration/broker-relay.test.ts` (fake upstream: every token form, the key only in
the service's header, a real-looking key refused unforwarded, destinations / models / bad paths,
the Japanese no-key refusal, upload URL rewrite + continuation, redirects, a provider echoing the
key, internal destination, size limit, revoked token, **no key in any answer, log line or table,
no token in any log line**), `client/tests/broker-env.test.ts` (the agent's CLI never gets its vendor's variables; placeholder
vs nothing; a shell key or a foreign relay URL never reaches an AI process),
`client/tests/broker-token-store.test.ts` (one token per consultation and department, refreshed
before expiry, failure → nothing, no token in the log), `tests/integration/broker-records.test.ts` (one record per call with who / department / host
/ path / model / sizes / tokens and nothing secret, tokens split across chunks, refusals filed by
who decided, a stopped key → `stopped`, stop-all → live tokens revoked (also after resuming) and all or nothing, member and token caps
(mutation-checked), an app cannot forge a relay record), `tests/integration/broker-relay-https.test.ts` (real HTTPS to a
local provider with its own certificate: internal address refused before connecting and allowed
by the exception, one internal answer among several refuses, one DNS lookup, TLS checked against
the name, ACB's User-Agent when none and a caller's own kept, the whole route end to end — SSRF
guard mutation-checked), `tests/unit/net-ranges.test.ts`
(every internal form refused, public ones pass),
`tests/unit/broker-relay-definition.test.ts` (K9 ids, base URLs, header names and formats that
would open the relay are refused), `tests/integration/broker-relay-generic.test.ts` (K9: owner/admin
only, the host fixed for every key, base path, the key only in the configured header and format,
the token / cookies / hop-by-hop / the client's copy of the header never forwarded, a real-looking
key refused unforwarded, redirects, record / stop-all / caps, own keys, no host change or removal
while keys exist, the additive migration, **no key in any answer, log line or table**),
`tests/integration/broker-key-check.test.ts` (HubSpot's check, 401 not saved / 403 `limited`; the check goes only to the fixed host — not sent
when the key may not go there or a generic service has no check path —, GET without a body, the
key only in the service's header; a refused key is not saved and a replaced one stays; network
failure / unclear answer saved with that result; off → nothing sent; the marker; **no key in any
answer, log line or table**), `tests/integration/own-broker-keys.test.ts`
(own keys only where allowed (switch, rule, destinations), the admin's one switch per service,
one per service, an admin's stop
survives a replace, deleting only one's own, a token then uses it, 503 without a KEK, **no key
value in any answer, error, log line or table**), `client/tests/ipc-app.test.ts`
(「brokerKeys:save … never hands it back to the renderer」: refusals and offline answers carry
no part of the key even when the server quotes it; nothing logged), `client/src/features/settings/own-keys.test.ts`
(the page never promises a key the server would not use), `admin/tests/key-broker.test.tsx` (menu for admins only, the value is
sent once and never shown, editing never sends it, a non-exact host cannot be saved, the
off message; a generic service is saved only with https to one exact host and a safe header,
and its keys go only there; the one own-key switch sends only `{ allowed }`; a saved key's check is
said and a refused key reported unsaved, never showing the value; a check path must be plain). Tests use
obviously fake values (`fake-test-key-NOT-REAL…`) and KEKs made in temp dirs.
