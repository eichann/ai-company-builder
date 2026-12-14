---
paths:
  - "client/electron/features/skill-shelf/**"
  - "client/shared/skill-shelf.ts"
  - "client/shared/department-skills.ts"
  - "client/electron/features/chat/department-skill-folders.ts"
  - "client/shared/chosen-skill.ts"
  - "client/electron/features/chat/chosen-skill.ts"
  - "client/tests/chosen-skill.test.ts"
  - "shared/core/plugins.ts"
  - "shared/core/plugin-*.ts"
  - "shared/core/upstream-path.ts"
  - "server/tests/unit/plugins.test.ts"
  - "server/tests/unit/plugin-browser-declaration.test.ts"
  - "server/tests/fixtures/plugins/**"
  - "shared/types/plugins.ts"
  - "server/src/ports/plugins.ts"
  - "server/src/adapters/plugin-shelf.ts"
  - "server/src/adapters/plugin-collect.ts"
  - "server/src/cli/collect-plugins.ts"
  - "server/tests/unit/plugin-collect.test.ts"
  - "server/src/adapters/sqlite/plugins.ts"
  - "server/src/services/plugin-shelf.ts"
  - "server/src/services/plugins.ts"
  - "server/src/services/plugin-service-common.ts"
  - "server/src/services/plugin-evaluation.ts"
  - "server/src/services/plugin-views.ts"
  - "server/src/services/plugin-relay-scope.ts"
  - "server/src/services/plugin-ai-tools.ts"
  - "server/src/services/plugin-audience.ts"
  - "server/src/routes/plugins.ts"
  - "server/tests/unit/plugin-shelf.test.ts"
  - "server/tests/unit/plugin-contract-v2.test.ts"
  - "server/tests/unit/plugin-contract-v3.test.ts"
  - "server/tests/integration/plugins.test.ts"
  - "server/src/adapters/upstream-practice.ts"
  - "server/src/services/plugin-connector.ts"
  - "server/src/ports/connector-wire.ts"
  - "server/src/adapters/crm-hubspot.ts"
  - "server/src/services/outside-words.ts"
  - "shared/core/outside-words.ts"
  - "shared/testing/service-names.ts"
  - "server/src/services/plugin-import.ts"
  - "server/tests/unit/plugin-connector.test.ts"
  - "server/tests/unit/plugin-schema-migrations.test.ts"
  - "server/tests/integration/plugin-import.test.ts"
  - "server/tests/helpers/fake-upstream.ts"
  - "server/tests/helpers/plugin-packages.ts"
  - "server/tests/fakes/hubspot/**"
  - "server/tests/fakes/google/**"
  - "server/tests/fakes/portal/**"
  - "server/src/services/plugin-operations.ts"
  - "server/src/services/plugin-operation-*.ts"
  - "server/src/services/plugin-calls.ts"
  - "server/tests/integration/plugin-calls.test.ts"
  - "server/tests/unit/plugin-call-answer.test.ts"
  - "server/src/lib/plugin-access-log-retention.ts"
  - "server/src/services/plugin-mapping-check.ts"
  - "server/tests/integration/plugin-mapping-check.test.ts"
  - "admin/src/app/companies/*/integrations/**"
  - "admin/src/app/companies/*/business/**"
  - "admin/src/components/business/**"
  - "admin/src/components/plugins/**"
  - "admin/src/lib/integrations.ts"
  - "admin/tests/integrations.test.tsx"
  - "server/tests/integration/plugin-operations.test.ts"
  - "server/tests/integration/plugin-run-gate.test.ts"
  - "client/shared/plugin-operations.ts"
  - "client/electron/features/plugin-operations/**"
  - "client/src/features/chat/components/PluginOperationCard.tsx"
  - "client/tests/plugin-tools.test.ts"
  - "server/src/services/plugin-distribution.ts"
  - "server/src/composition/plugins.ts"
  - "server/tests/integration/plugin-distribution.test.ts"
  - "client/electron/features/plugins/**"
  - "client/shared/plugin-packages.ts"
  - "client/tests/plugin-packages.test.ts"
---

# Connector and business plugins (milestone 3): declaration, mapping, field policies

Owner design 「節目3 プラグインの仕組みと HubSpot」 (2026-10-31, every §6 recommendation
approved, §8 rules 1–4). A connector plugin connects a company to an outside system (HubSpot
first); a business plugin is a piece of work (「法人営業」) that may use one. Screen plugins (tabs,
isolated views) are milestone 5 and not covered here.

## Two roles: a connector is a shared part, a business plugin uses it (owner, 2026-11-01)

The dependency points one way: **business → connector**. (#372's first cut had it the other way —
`maps_to`, installing HubSpot needed 法人営業 — and the owner found that 「明確におかしい」.)

- A **connector** (HubSpot) is a company-wide shared part, like Google: installed, turned on and
  stopped on its own; it knows nothing of business plugins. Its declaration (one with a `service`)
  holds the service, `base_url`, `account_info` (the account check), `scopes` /
  `operation_scopes`, its `objects` (calls) and its `operations` — generic windows on the service
  (`refresh_deal` read a deal, `update_deal` update a deal's properties, `log_meeting` / `add_note`
  create an engagement on a deal, `create_deal`) with what each needs (`kind`, `object`,
  `attach_to`, `reaches`, `undo`, `content`, `association_type`, `correlation_property`), and
  optionally `notification_senders` (≤ 20 addresses or `@domain`s: the service's own notification
  mails, left out of the mail intake while the connector is installed, on, unchanged and not
  stopped — `inbox.md` "Notification mails of connected services"). The
  company's install of it holds the company key (key broker; never shown), the connection and
  account, the relay read scope and the relay's read-only switch. It refuses, naming where each
  belongs now: `types` / `types/`, `maps_to`, an object's `record_type`, an operation's `who` /
  `decision` / `note` / `policy` / `fields`, `field_policy_defaults`, `mapping.yaml`.
- A **business plugin** (「法人営業」, `corporate-sales`) owns its types (and, with milestone 5, its
  flows) and carries **how it uses the connector**:
  ```yaml
  types: [deal, customer]
  connector: hubspot >= 0.3.0          # the one connector it can use, and the oldest version it accepts
  objects:                             # connector object → its type (`{}`: used without a record, e.g. contacts)
    deal: { record_type: deal }
    company: { record_type: customer }
    contact: {}
  operations:                          # the connector operations it uses, and who may run them
    update_deal: { who: [assignee, dept_manager, admin, ai], note: optional, decision: true }
    log_meeting: { who: [assignee, dept_manager, admin, ai], policy: prior }
  field_policy_defaults: { next_step: auto, stage: prior, … }
  ```
  plus `types/<name>.md` and the recommended `mapping.yaml` (field mapping, fields written back,
  people tables, policies, approvers). `connector` is the only new key: `objects` / `operations` /
  `record_type` / `who` / `decision` / `note` / `policy` / `field_policy_defaults` moved here from
  the connector (§8-1); `maps_to` is gone and `fields: mapped` (it had one value) is implied. A
  business plugin without `connector` works inside ACB only (then `objects`, `operations`,
  `field_policy_defaults` and `mapping.yaml` are refused); one never has `service`, `base_url`,
  `scopes`, `operation_scopes` or `account_info`.
- **What runs is the combination** (`combineUse(business, connector)`, `shared/core/plugins.ts`):
  the connector's facts with the business plugin's choices, keyed by the business plugin (its id /
  version; the connector's label as the outside system's name). **Only the objects and operations
  the business plugin declared are in it**, each with its `who`, rules and policies, on its own
  types — two business plugins using one connector each get their own combination and never each
  other's permissions. Refused (→ `connector-mismatch`) when the connector is another id, older than
  `connector`'s version, or lacks a used object / operation, or a used operation's object is not
  one of the business plugin's types.
- **Keyed by the business plugin** (the server gate is the pair business plugin × connector
  operation): the mapping, acknowledgements, import, links (`plugin_external_links.plugin_id`),
  operation records, the ledger's `source` / `action`, routes `/plugins/<business>/…` and the AI's
  tools (`corporate-sales__update_deal`). The import skips an outside object another business plugin
  brought in (problem 「ほかの業務の記録」), and refresh / operations / similar records only use the
  plugin's own links (`NOT_LINKED`, nothing asked outside).
- **Turning a business plugin on stores its types at once** (`storeBusinessTypes`, source
  `plugin`), connector or not. Without its connector (not installed, off, stopped, too old, no
  key…) it still works inside ACB; only its connector-backed parts (import, relay reads it relies
  on, write-back) stop, and say so (`connector-*`, the admin's 「HubSpot との行き来は止まっています」).
  Turning a connector on never needs a business plugin.
- **One owner per type name**: the core's types (`CORE_TYPE_FILES`) cannot be a business plugin's
  (refused on the shelf); in a company, installing a business plugin owning a type another
  installed business plugin owns is 409 `TYPE_OWNED_ELSEWHERE`. Connectors own none.
- **Never reused or inherited** across slightly different work (owner): another kind of sales
  gets its own business plugin, copying a type is fine. The core keeps only generic links (a
  link's target is a label, `records.md`).
- The role is not a key: a declaration with `service` is a connector (`PluginManifest.role`); one with
  `browser` is a browser connector ("Browser connectors (contract only)").
- Old shapes: `hubspot@0.1.x` (types of its own) and `hubspot@0.2.0` (`maps_to`, record types,
  `who`) are refused on the shelf with the reason; an install of one shows `not-on-shelf` and every
  business plugin using it `connector-missing` until an owner / admin chooses a current version.
  Nothing is migrated (no production data).

## A plugin is data only

- A package = `plugin.yaml` (the **declaration**) + `types/<name>.md` (a business plugin's types,
  same format as `.acb/types/`; a type may declare `place_follows: <its parent link>` — a 収録 follows its
  番組's 見える範囲: made with the parent and no place it takes the parent's, and it is never seen by more
  people than the parent; under an owner-only or members-only parent it is refused, `PLACE_NOT_FOR_TYPE`;
  an import never links a parent it would be wider than — `records.md` "Following the parent's 見える範囲",
  step 2b; no core change per plugin) + optional `mapping.yaml` (a business plugin's recommended
  **mapping**, checked against its connector when it runs). No program:
  the core's one connector (P5) makes the calls the declaration describes. This keeps other
  people's code off the server (0.15) and the line between the AGPL core and paid plugins clear
  (0.17).
- Shape and rules: `shared/core/plugins.ts` (`parsePluginManifest`, `validatePluginPackage`,
  `parsePluginMapping`, `combineUse`) — the one entry point every package imports; the rules live
  in one module each (`plugin-declaration.ts` the parsed shape, `plugin-declaration-rules.ts`
  forbidden keys / type names / path templates, `plugin-manifest.ts` with
  `plugin-connector-declaration.ts` / `plugin-business-declaration.ts` / `plugin-call-declaration.ts`, `plugin-package.ts`,
  `plugin-mapping.ts`, `plugin-policies.ts`, `plugin-values.ts`). YAML is the strict `yaml-lite` subset. Keys English,
  `label`s Japanese.
- **Unknown keys make the whole package unusable**, anywhere (top level, object, endpoint,
  operation, mapping). Keys someone might reach for get a specific reason
  (`FORBIDDEN_KEY_REASONS`): a program (`script`, `code`, `command`, `exec`, `run`, `start`,
  `tools`, `hooks`), a condition or expression (`when`, `if`, `expression`, `formula`), another
  destination (`url`, `host`, `hosts`, `redirect`), a key value (`key`, `api_key`, `token`,
  `secret`), approval rights (`approve`, `approver`).
- `min_app_build` (optional, any contract): the commit date (`"YYYYMMDDHHmmss"`) of the oldest desktop-app build
  the package works with; required when it writes an interface's new name (`work`, `actor`, `artifact`), at or
  after the apps that read them (`records.md` "Interface names"). **A whole-package minimum** ("A package that needs
  a newer app" below; agy review 2026-12-14 — it gated the screens only before); an app before the key refuses the
  manifest (unknown key), so it uses none of it either.
- **A package that needs a newer app** (`client/shared/plugin-app-build.ts` `packageNeedingNewerApp`, the one rule:
  `min_app_build` read with the strict YAML subset alone, so a declaration this app's parser does not know still says
  it; a value that is no commit date, a development or unknown build → needs one): the app's package store
  (`electron/features/plugins/store.ts`, given `BUILD_INFO.version`) verifies it as any package, then **does not keep
  it** — no folder, so the procedure reader, the frame's files and the bridge (all read only what the store keeps) find
  none — and remembers it by fingerprint and build (not fetched again by the same build; a new build judges it again,
  and a folder kept before — by a build before this rule, or after a downgrade — is judged again at every sync and
  removed when it needs a newer app). **Known, left to the owner**: an app released before this rule, and the moment
  before this app has verified a newly listed package, are not held back by this gate (the server does not check the
  caller's build on a step's start or a claim); today no package needs it (the new names are refused on the shelf). The entry points that start work ask the store's one gate
  `needsNewerApp(companyId, pluginId)` (any version of the plugin the company lists needing one: the safe side), handed
  in by `main.ts`: 「AI の番」's plugin steps (`claims.ts`: not listed, not claimed — another PC with a newer app takes
  them), outside works (`outside-work-runs.ts`, the same), a person's start of a step (`plugin-steps/ipc.ts`: refused
  before the server is asked, 「この手順を使うには、アプリを新しくしてください。」). Its tab stays and says
  「このプラグインを使うには、アプリを新しくしてください。」 (`needingNewerApp` → `screens.ts`, `PluginScreens.needsNewerApp`;
  no frame, peek, sections or file actions). Test: `client/tests/plugin-needs-newer-app.test.ts` (each gate, and the
  inventory of what `main.ts` hands each entry point — mutation-checked).
- `contract` must be one of `PLUGIN_CONTRACTS` (1, 2 or 3 — "Contract 2", "Contract 3" below); another value →
  not used (0.17's plugin contract). A contract-1 package is read exactly as before.
- **One destination**: `base_url` through `parseRelayBaseUrl` (https, port 443, exact public host,
  no user / query / fragment). When `service` is a built-in broker service, the host must be one
  of its hosts. The key comes from the key broker's `service` (company key, P4/P5); the
  declaration never holds or sees a key value.
- **Fixed calls**: per object at most `get` GET, `search` POST, `update` PATCH, `create` POST,
  `archive` DELETE, `properties_list` GET, `stages_list` GET (`PLUGIN_ENDPOINTS`; the method is
  fixed per call). Paths (`checkPluginPathTemplate`): `[A-Za-z0-9/_.{}-]`, `{id}` the only
  placeholder (exactly once for get / update / archive, never for the others), no `?` / `#`, and
  the relay's own path rule (`shared/core/upstream-path.ts` `checkUpstreamPath`, the same
  function `services/broker-relay.ts` uses): no `//`, `..`, `%2f`, `\`, control characters.
- **Operations** (`kind` read / update / create; the connector declares them, the business plugin's
  `operations` adds who and the rules — "Two roles"): `who` (person fields of the record's type or
  `PLUGIN_ACTORS`: `viewer` = anyone who can read the record, `ai` = the member's AI — only on
  records its owner can read and only what its owner may do —, `dept_manager`, `admin`; a plugin
  never says `anyone`), `reaches` internal / external, `undo` (update: restore_previous / none;
  create: archive / none), `note`, `decision: true` (only on operations that write: the reason
  is part of the ledger entry and **the AI must give one** — a note drafted from the
  consultation, citing its basis; optional for people. `update_deal` is a decision,
  `refresh_deal` is not). An update
  writes only the mapping's `write: true` fields. A field of kind `tags` cannot be mapped at all
  (its stored JSON text would be written outside as is; `records.md` "Tags"), test
  `tests/unit/plugins.test.ts` "a tags field cannot be mapped".
- **Creates** (milestone 4, design §3-6): every create names `correlation_property` (a unique-value
  custom property the company makes in the outside system, e.g. `acb_operation_id`; the core writes
  the operation id there so a lost answer is looked up, never re-sent). Two shapes: **attached**
  (`attach_to` an object with a record type; `content { title | body | at | outcome: <outside
  property> }` — fixed slots, no expressions — and `association_type`, e.g. HubSpot's 212 meeting →
  deal: `log_meeting`, `add_note`), or **creating a record** of the object's type in the business
  plugin (no `attach_to`, the mapping's written fields, its title from the mapping's `title.from`:
  `create_deal`). The business plugin's use of a create may carry its own `policy` (default `auto`,
  `prior` when external or creating a record); the
  company overrides it in the mapping's `policy` by operation name (`log_meeting: auto`,
  `effectiveOperationPolicy(manifest, op, mapping)`). **Creating a record is never `auto`**
  (declaration, mapping, run time), like an external operation.

## Contract 2: steps, roles, settings, screens (plan C1, stages 4a / 4b)

The syntax of 4a and 4b is fixed here once (`shared/core/plugin-flow-declaration.ts`,
`plugin-settings.ts`, `plugin-fingerprint.ts`); later items add behaviour, **not keys**. Only a
business plugin saying `contract: 2` may write the flow keys; on contract 1 they are refused
(「contract: 2 の包みだけ」), on a connector always (「業務のプラグインだけ」), so contract-1 packages
keep working unchanged.

```yaml
contract: 2
types: [deal, customer]
connector: hubspot >= 0.3.0
operations:
  update_deal: { who: [assignee, role:sales_manager, ai], decision: true }   # amount: money (types/deal.md)
  issue_invoice: { who: [role:sales_manager], decision: true, moves_money: true } # moves money, writes no money field
field_policy_defaults: { confidence: auto, next_step: auto }   # 確度・次のアクションは自動、金額は承認
roles:                                   # the business declares; who fills it is the company's (C3)
  sales_manager: { label: 営業の責任者 }
settings:                                # rung ① below: typed parameters, never branches
  approval_amount: { label: 承認が要る金額, kind: number, default: 1000000, min: 0 }
  reply_within:    { label: 返事の目安, kind: duration, default: 1d, min: 1h, max: 14d }
  amount_approver: { label: 金額を承認する人, kind: role, default: sales_manager }
  mail_service:    { label: メールを送るサービス, kind: connector, connector_role: mail.send }
steps:
  prepare_proposal:
    label: 提案書を用意する
    for: { type: deal, state: open }     # the plugin's or a core type, a non-final state
    start: person                        # person: opens a consultation (a company may start it by itself: plugin-steps.md); ai_turn: automatic (C5)
    procedure: { default: steps/proposal.md, overridable: true }
    tools: [records, plugin_operations, files_read, files_write]
    connector_roles: [mail.read]
ui:                                      # shown by the app's four slots (4b A6, plugin-frame.md)
  bridge: 1
  tab: { label: 案件, icon: Briefcase, entry: ui/index.html }
  peek: { implements: request, state_group: mine }
  record_sections: [{ type: deal, label: 提案の材料, entry: ui/deal.html }]
  file_actions: [{ label: 案件の資料にする, entry: ui/attach.html, kinds: [pdf, document] }]
upgrade:                                 # where work pinned to an older version may move here
  from: 0.1.0
  at: [{ type: deal, state: open }]
```

- **Steps** run on the member's PC, always: there is no key that places anything on the server
  (`runs_on`, `server`, `runtime`… are refused with that reason) and the trigger is the record's
  state (`for`) only (`cron`, `schedule`, `when`, `if` refused). `tools` is a fixed list
  (`PLUGIN_STEP_TOOLS`: records, plugin_operations — only with a connector —, approvals,
  outbound_draft, web_research, files_read, files_write); `connector_roles` are role names
  (`mail.send`) resolved against the core's list of connector roles when the step runs (that list
  is lane B's `connector-roles.ts`, not this file). **No scripts in 4a** (§5-11): `scripts` in a
  step or at the top and a `scripts/` folder are refused.
- **Procedure** (coordinator, 2026-11-02): `default` is a file under `steps/`, always present;
  `overridable: true` lets a company map the step to one of its Skills (`.claude/skills/<name>/`;
  div's `sales-proposal-v1` for 「提案書を用意する」) — the company setting is `PUT
  /plugins/:pluginId/step-skills/:step` (C5, `plugin-steps.md`), checked with
  `companySkillOverrideProblem`. The declaration never names a company Skill. **The
  step's `tools` and `connector_roles` stay the ceiling** whichever procedure runs
  (`stepToolsFor`: what a Skill asks for is cut to the step's list).
- **Pinned per work** (owner decision 2026-11-01 night): a work's step runs with what was pinned at
  its first run — the plugin procedure at version + fingerprint, or the company Skill by its
  content fingerprint (the one #403 records in consultations): `PluginStepProcedurePin`, stored by
  C5 (`plugin_step_pins`, `plugin-steps.md`). Work moves to a newer version only at `upgrade.at` points, from `upgrade.from` on. An
  emergency stop of a version stops pinned work too.
- **Roles**: declared names; `role:<name>` in a business operation's `who`, a type's action `who`
  or a mapping's `approval_by` only for a declared role (refused on contract 1). Who holds them is
  C3's (`plugin-roles.md`): the engine's `who`, the approvers and an operation's `who` resolve them.
- **Money, per field** (`money: true` on a type's field — kind `number`, `source: server`; e.g.
  `amount: { label: 金額, kind: number, source: server, money: true }` in `types/deal.md`): any
  write of that field asks first, whichever operation writes it, in any step, through any
  mapping; the operation's other fields keep their own policy (one `update_deal`: 確度・次のアクション
  `auto`, 金額 an approval request). `auto` for it is refused where it is written — the plugin's
  `field_policy_defaults` (`validatePluginPackage`) and the company mapping's `policy`
  (`parsePluginMapping`) — and held to `prior` at run time (`effectiveFieldPolicy`, also for a
  field read from the same outside property). A type's action may not name it in `args` (so no
  `ok_from` reaches it) and the record engine's create may not fill it (`records.md`). **Not
  blocked: the external writer** (`createExternalRecordWriter`, imports and confirmed writes):
  the outside system is the source of truth for money, so a mirrored amount is created and
  updated freely — never extend the money block to it (`record-money-field.test.ts` fails).
  **One place** (`plugin-declaration.ts`): `moneyField` (the field) and `asksFirst` /
  `priorFieldWriters` (the operation), joined by `writeAsksFirst`, which `effectiveFieldPolicy`
  uses. Tests: `tests/unit/plugin-contract-v2.test.ts` "a field that holds money",
  `record-types.test.ts`, `record-money-field.test.ts` (mutation-checked). Fixture: `sample-flow`.
- **Money, per operation** (`moves_money: true` on a business operation that writes; contract 2
  only, refused on a connector — the business says what its use of an operation means; for an
  operation that moves money without writing a money field, e.g. issuing an invoice): the operation asks first
  exactly like one with `reaches: external` (`asksFirst` in `plugin-declaration.ts`): its fields
  and its create policy are never `auto`: written that way it is refused (owner: make the mistake
  impossible to write) — a field it writes as `auto` in `field_policy_defaults` (`combineUse`) or
  in the mapping's `policy` (`parsePluginMapping`, via `priorFieldWriters`), a declared create
  `policy: auto`; a create's default is `prior`; and `effectiveFieldPolicy` /
  `effectiveOperationPolicy` still hold them to `prior` at run time. In a step's run it is only an approval
  request. The connector's `reaches` stays the one place for "outside"; money is the business's.
- **Screens** (`ui`): `bridge` is the bridge version (1); entries are files under `ui/` (no URL,
  no `..`); the peek is drawn by the core (no `entry`); `connect`, `csp`, `permissions`,
  `preload` refused (the frame has no network and is given nothing). `file_actions` (added with
  A6, owner decision 節目5 §40: 「やることにつなぐ…」 is the task plugin's): at most
  `MAX_PLUGIN_FILE_ACTIONS` (3) right-click items, each `{ label (≤ 30), entry, kinds }`; `kinds`
  are the core's file kinds (`shared/core/plugin-file-kinds.ts`: `file`, `folder`, `markdown`,
  `text`, `pdf`, `image`, `spreadsheet`, `document`, `slides`), never extensions or paths; the
  menu, its icon and which file is which kind are the core's (`fileActionApplies`).
- **Where an operation may be called from** (`via: [screen, plugin, run]` on a business
  operation use, contract 2 only; absent = `[screen, run]`; copied by `combineUse`; plan 4b B6):
  the operation checks refuse another caller with 403 `NOT_VIA`; from a plugin's screen (the
  bridge) an operation is only ever an approval request. Details: `plugin-frame.md`.
- **Settings** are parameters only: `number` / `duration` (`30m`, `2h`, `3d`) with `min` / `max`,
  `choice` (`options`, `option_labels`), `boolean`, `role` (a declared role or `dept_manager` /
  `admin`), `connector` (which connected service serves a connector role; no default — the
  company chooses). Every one but `connector` has a default within its bounds. Keys that would
  branch the flow (`when`, `if`, `then`, `states`, `actions`, `steps`, `next`, `goto`, `selects`,
  `enables`…) are refused: a different flow is a different plugin. A company's value is checked
  with `settingValueProblem`; steps and approval rules read them (later items).
- **Package folders**: `steps/<name>.md` (flat; exactly the files the steps name), `ui/…` (html,
  js, mjs, css, json, svg, png, jpg, gif, webp, woff, woff2; at most three folders deep, 200 files,
  2 MB each, 10 MB in all), `signature.yaml`. Contract 1 and connectors may have none of them.
- **Fingerprint v2** (contract 2): each file's sha256 over its bytes, listed `<sha256>  <path>\n` in
  name order after `acb-plugin-fingerprint-v2\n`; the fingerprint is that listing's sha256
  (`pluginFingerprintV2`, hash injected — the app computes the same in C2). `signature.yaml` is not
  part of it. Contract 1 keeps v1 byte for byte (installs keep matching).
- **Signature slot** (§5-12): `signature.yaml` = `signer` (`div`, or `company:<id>` — that
  company's own key, only for `kind: company` with `available_to: [<that id>]`), `algorithm:
  ed25519`, `key_id`, `value` (base64) over `pluginSignedMessage(id, version, fingerprint)`.
  Shape-checked on the shelf and kept as `ShelfPackage.signature`; **not verified and not
  trusted** — verification (a public key the app carries) comes before packages go to outside
  companies. The planned verification is a signed list per company instead (`plugin-trust.md`;
  P1 has the format and the checks, nothing enforces them yet).

- **Contract 3** keeps all of this (`contract >= PLUGIN_CONTRACT_V2` everywhere; flow keys, `ui/`, the
  signature slot, fingerprint v2 — a contract-1 package keeps v1).

### Fitting a company the plugin does not quite fit (owner's ladder)

① **settings** (above) → ② **role assignment** (C3) → ③ **a company Skill as a step's
procedure** (`overridable`) → ④ **a company extension of a plugin type** (`.acb/types/<name>.md`,
higher version, additive — `records.md`) → ⑤ **a separate business plugin** (copy, never inherit).
Try them in that order; a declaration key that would let a company change the flow is never the
answer.

④ and plugin upgrades (C2): a company's extension of a plugin type survives a newer plugin version.
`businessTypePlan` (`services/plugin-service-common.ts`) never stores a plugin type over one whose
definition in force is the company's (`record_types.source = 'file'`); it compares them with
`companyExtensionConflicts` (`shared/core/plugin-type-upgrade.ts`): the company's version no longer
higher, or the company's definition lacking / changing something the new plugin type has
(`compareTypeDefinitions` breaking, field / link / state / action / shared type / storage, and a
`place_follows` the new plugin type has that the company's drops or points elsewhere — `records.md`
"Following the parent's 見える範囲"; the engine applies it since step 2b). Installing
another version while on, or turning on, with a conflict → 409 `TYPE_EXTENSION_CONFLICT` +
`conflicts` (Japanese sentences naming the type), nothing changed; the company (div's FDE) updates
its `.acb/types/<name>.md` first. The import's `storeBusinessTypes` skips such a type the same way.
Company fields are never dropped. Test: `tests/integration/plugin-distribution.test.ts` (mutation-checked).
**A newer plugin version is checked like a company's own type change** (2026-12-12; before, only the
versions were compared and the newer one stored over): when a type of the version in force came from
a plugin (not the company), `businessTypePlan` compares the new definition with it
(`compareTypeDefinitions`); a breaking change — a field, link, state, action or shared type removed
or renamed, a kind / target / storage changed, `place_follows` dropped — is never stored, and the
same version with another definition is refused too (「…同じ版なのに中身が違います」). Installing
it while on, or turning it on, → the same 409 `TYPE_EXTENSION_CONFLICT` + `conflicts` (「型「deal」:
この版（版 5）は、いまの版（版 4）から「欄「close_date」を消す（名前を変える）」変更です…」), its `error`
saying the change is the plugin's (`TYPE_UPGRADE_BREAKING`); the import's `storeBusinessTypes` skips
it. An additive version and a type's first install are stored as before. Same test, 「a newer plugin
version is checked…」 (mutation-checked).
**Choices a company's extension adds** to a plugin type's choice field count wherever the mapping is
read and in the AI's tools (`useFor` in `plugin-evaluation.ts`, `withCompanyChoices`): div's 確度 in 8
steps can be mapped. Only the choices and their labels; kinds, `money` and fields stay the package's.
Test: `tests/integration/plugins.test.ts` 「the choices a company's extension adds…」.

## Contract 3: calls beside operations (declaration only; `plugin-call-declaration.ts`)

For a service that is not HubSpot-shaped. **ACB does not relax its rules for a service; the service
conforms** (owner, 2026-11-05). New kinds go in a separate `calls` map beside `operations`, so
a connector's objects, operations and fixed calls are untouched and **a call never reaches
`manifest.operations`**: `plugins.aiTools` lists only that map and a released app's `pluginToolSpecs`
sends any kind it does not know to its update tool (`combineUse` keeps them apart; `kind: act` in
`operations` is refused); calls have their own list, `PluginAiTools.calls`. **`read`, `search` and
`document` run** ("Reading through a call" below); **a connector's `signature` and `events` are read by the
webhook endpoint** (`webhooks.md`: an outside service's signed events are checked and kept; nothing runs on them
yet) — only a connector declaring `signature: { scheme: standard_webhooks, max_age }` (the standard fixes the headers;
`hmac_sha256_ts_body` stays declarable but no endpoint verifies it) whose every event field says its shape (`kind: id |
code | number | boolean | date`, `values` for a code, `required`; event fields only, `EVENT_FIELD_KINDS`); an `act` runs only as
the write of an outside work (`outside-works.md`: a business plugin's `works` pins a read and one draft to one
subject, with a stored idempotency key; `plugin-calls.ts` `act`); a `poll` runs when an owner / admin asks
(`outside-works.md` "Reading the events list"); a business plugin's `events` stay declarations. Only keys present are parsed into the manifest (`calling`, `calls`, `events`, `polls`, all
optional), so older packages read exactly as before.

```yaml
# connector
contract: 3
auth: { type: company_key, header: authorization, format: bearer, slots: [read, act] }
account_info: { method: GET, path: /account, id_field: account_id, environment_field: environment, expected_environment: production }
actor: { member_header: X-ACB-Actor, email_header: X-ACB-Actor-Email }
limits: { per_minute: 60 }
errors: { map: { STATE_CHANGED: unknown-result } }
result: { path: "/operations/{id}", status_field: status, map: { done: applied, in_progress: pending } }
calls:
  diagnose:                # kind: read — GET, inputs in the query
    label: 状態を調べる
    kind: read
    path: "/people/{id}/diagnosis"
    inputs: { id: { kind: id, class: normal } }
    returns:               # an allow-list by fixed names: what is not named is not taken
      name: { class: personal, keep: summary, outside: true }
      history:             # a list of entries with fixed fields, one level deep
        each:
          note: { class: sensitive, keep: none }
  find_person:             # kind: search — POST, reading only, inputs in the body; may say items, cursor
    label: メールで人を探す
    kind: search
    path: /people/search
    inputs: { email: { kind: text, class: personal } }
    returns: { person_ref: { class: normal, keep: pointer } }
  pages:                   # kind: document — page (required) and list GET, search POST
    label: 案内のページ
    kind: document
    cite: viewer_url       # the field of page's answer holding the link to cite
    page: { path: "/pages/{id}", inputs: { id: { kind: id, class: normal } }, returns: { body: { class: normal, keep: pointer } } }
  resend:                  # kind: act — POST, inputs in the body
    label: もう一度送る
    kind: act
    nature: people
    path: /resend
    inputs: { person_ref: { kind: id, class: personal } }
    idempotency: { style: header }
    undo: none
events:
  recovered: { fields: { person_ref: { class: personal, keep: pointer } } }
signature: { scheme: hmac_sha256_ts_body, header: X-Sample-Signature, timestamp_header: X-Sample-Timestamp, max_age: 5m }
polls:
  events: { path: /events, cursor: { param: since, next: next_cursor }, items: events, type_field: type, every: 5m, fields: { … } }
# business plugin (contract 3)
calls:
  diagnose: { who: [role:support, ai] }
  resend: { who: [role:support, ai], decision: true }
events:
  recovered: { type: inquiry, match: person_ref, action: close_by_event }
```

- **Below contract 3 every new key is refused with the reason** (as the flow keys are); a connector's
  keys on a business plugin likewise; `calls` / `events` of a business plugin need its `connector`.
  Unknown keys at every level make the package unusable.
- **Every value is a closed choice or a plain name** (labels aside): no condition, computation or
  transformation (owner rule §8-1). `nature`: internal / people / money / irreversible. `class`: normal /
  personal / sensitive. `keep`: none / pointer / summary. `errors.map` targets: the core's failure classes (`CALL_FAILURE_KINDS` =
  `AI_RUN_FAILURE_CLASSES`: temporary / permission / bad-input / unknown-result). `result.map` targets: `CALL_RESULT_STATES` (applied / pending /
  failed / not_found). Input `kind`: id / text / number / boolean / date. `undo`: none only.
- **An input's closed values and bounds** (2026-12-03): `choices: [a, b]` on a `kind: text` input (1–50 distinct
  values, each ≤ 100 characters), `min` / `max` on a `kind: number` input (finite, `min ≤ max`); on any other kind,
  or written wrong, the package is refused (`parseInputBounds`). Optional on the stored manifest (parsed before
  2026-12-03: absent = any value). The calls' gate checks them (`plugin-calls.ts` `inputProblem`) with the kinds: a
  text is 1–`CALL_TEXT_INPUT_MAX` (2000) characters. Test: `tests/unit/plugin-works.test.ts`,
  `tests/integration/outside-works.test.ts` "the write's inputs" (mutation-checked).
- **Paths**: the fixed calls' rule, unchanged (`checkPluginPathTemplate`): `{id}` the only placeholder, at
  most once (`result`: exactly once; a poll: none); what a call is about is fixed in the path. `{id}` is
  filled by the required input `id`, of `kind: id`: a plain outside id, `EXTERNAL_ID_RE` (no `:` or `/`).
- **Personal data never goes in a URL**: `id`, and every input of a GET (`read`, `page`, `list`), are
  `class: normal`. Looking something up by personal data is a `search` (POST, inputs in the body); an
  `act`'s inputs are in the body too.
- **`returns`**: fixed names, one plain value each; `each: { <field>: … }` is a list of entries with
  fixed fields, one level deep. No paths, wildcards or free-form objects. Every other field of an answer
  (`status_field`, `items`, `cursor`, `id_field`, `environment_field`, `type_field`) is one name too.
- **Errors**: one flat shape, `code` at the top level of the error body; `errors` declares only the
  table of codes.
- **`who` on a call**: `role:<name>` (declared), `admin`, `ai`, with at least one person. Narrower than an
  operation's on purpose: there is no record, so no person field; `viewer` becomes `anyone`
  (`engineWho`), and `mayAct` lets `[ai]` alone pass for any member's AI when there is no record — all refused. `decision: true`
  only on an act (`combineUse`).
- **What arrives by itself** (`events`, a poll's `fields`) carries only `class: normal` or `keep: pointer`
  fields: the content is read by a call, by someone allowed to.
- **`calls` / `polls` need** `auth`, `actor` (`member_header` required; `email_header` optional; on a run
  with no member the header says `system`, `ACTOR_SYSTEM`, fixed) and `account_info` naming the account's
  id and environment (`id_field`, `environment_field`); a call reads only when the package also states
  the environment its key must report (`expected_environment`, a plain name). **An act** also needs `idempotency` (a lost answer
  must not double it). A call may not share an operation's or search's name (one tool name).
- **Headers**: `auth.header` holds only the key. No other declared header may be it, `Authorization`,
  `Idempotency-Key`, one another, or one the way out owns (`RESERVED_HEADERS`: `Host`, `Cookie`, the
  method overrides…).
- **`combineUse`**: only the calls and events the business plugin declared, each with its `who` /
  `decision` / reaction; a use of what the connector lacks → `connector-mismatch`, and an event's `match`
  must be a field of the event and of the event's `type`, its `action` an action of that type
  (`validatePluginPackage`). The connector's facts travel as `calling`; `polls` only with an event.
### Reading through a call (`services/plugin-calls.ts`, `shared/core/plugin-call-answer.ts`)

```
POST /api/companies/:companyId/plugins/:pluginId/calls/:call   a person { part?, input?, cursor? }
POST /api/records-ai/plugins/:pluginId/calls/:call             their AI (a read token is enough)
GET  /api/companies/:companyId/plugins/:pluginId/access-log    owner / admin
```

- **The gate**, each refusal sending nothing, in this order: a person is there (`callStepRefusal`), the
  records switch, `active()`, the AI's stops, the call exists (own property), `who` (`mayRunAt`), the inputs
  (declared names only, each of its `kind`: an id `EXTERNAL_ID_RE`, text 1–2000, a finite number, a date),
  the cursor (only on a listing with one, `CALL_CURSOR_RE`), the member's share of the pace, the account.
  Repeated before every attempt (`precheckFor` and the stops).
- **"AI 単独では読めません"** (§6; `callStepRefusal`, owner rule): **no execution run reads** — a core step's
  (auto-read minutes running as a role holder), a `start: ai_turn` step's, any token bound to a run, and a token
  issued without `run` for the conversation of an open run of the member (`inRunConversation`,
  `ai_runs.conversation_id`) → the one answer `NOT_IN_STEP`, and `aiTools` lists no call for either. **One exception
  (owner decision, outside works)**: the run of an event-started outside work on its responsible member's PC reads that
  work's own subject and writes its one draft through the work's routes (`outside-works.md` "The responsible member's
  PC": `ownRun` — that work's own run, running, its lease live — and the run's token scoped to those routes); no other
  call, work or run. **Within it** (owner decision D2, 2026-12-05; `outside-works.md` "Reading around a work"): the reads
  around the work its kind declares (`context`), and a read about the work's person there passes a `who` without `ai`
  when the member passes it as a person — through a `WorkReadPermit` only `outside-works.ts` makes; a consultation's AI
  reads exactly as before. A member's own consultation reads as `who`
  allows; a consultation of a business plugin's step only when the step is `start: person`, has
  `plugin_operations` and its plugin declared the call (`stepAllowsCall`, which the tool list asks too).
  Narrower than an operation's gate on purpose.
- **`who`**: `mayRunAt` resolves `role:` with the company's assignment. The AI passes only if its member
  holds the role, and only where `ai` is listed. An owner is no holder unless `who` says `admin`. A member
  removed from the company leaves every role (`companies.removeMember` → `pluginRoles.forgetMember`).
- **The AI's stops** (`agent-stop.md`): the company's or the member's stop of the whole AI, and a stop of the
  `mcp-external` or `web` kind, refuse an AI's read (`ACB_STOPPED`) and end it before its next attempt.
  A person's read is not the AI's.
- **The pace**: the connection's `limits.per_minute` (the connector waits up to 15 s, else `temporary`), and
  each member's share, a quarter of it per minute: over it, 429 `CALL_PACED` before anything goes out, no log
  line, and the refusal does not count (a looping AI cannot grow the log or starve the team). Each refusal adds
  one to a count per member and hour (`plugin_call_paced`: member, hour, count; nothing of the read), shown as
  `paced` with the access log for 30 days and gone after a year.
- **`active()` needs no mapping** for a use of calls alone (no object, no operation).
- **The account**: `account_info` read as `system`. The id and environment must be plain ids; the environment
  must be the package's `expected_environment` (none stated → 409 `ENVIRONMENT_NOT_STATED`, another → 409
  `ENVIRONMENT_MISMATCH`); the account is bound as `<id>.<environment>`, another one → 409 `ACCOUNT_CHANGED`.
  A check stands 5 minutes per connection and key value (`<keyId>.<secretUpdatedAt>`): a replaced key is
  checked at once. **An account that cannot be read says why** (409 `ACCOUNT_UNREADABLE` +
  `details` `PluginCallFailureDetails` { `reason: 'account-check'`, `kind` (the connector's, or
  `unreadable` for a 2xx without the declared fields), `status` when the service answered, `cause`
  the connector's fixed word }), and the sentence names the status in plain words: 403 →
  「つなぎ先が 403 を返しました（入口で断られています）」, 401 → 鍵が受け付けられていません, no answer →
  届きませんでした. Before (staging 2026-11-06), a load balancer's 403 was only 「確かめられません」.
- **The way out** (`connector.callDeclared`): the id through `EXTERNAL_ID_RE`, the key revealed before each
  attempt and only into `auth.header`, the pace of `limits`, read retries as for any read. Every read sends
  the actor header `acb_member_<id>` (`system` on the account check) and the email header only with the
  member's own active Google grant's address, when it is one.
- **What comes back** (`keepDeclared`): only what `returns` names, one plain value each (an object, a list or a
  number that is not finite in a plain field is dropped); everything else is left out and counted (`dropped`).
  **Every string but a plain id is wrapped** as outside text (`CALL_OUTSIDE_HEADER` / `_FOOTER`,
  `findInstructionLikeText`, a flag never a filter), whatever its class: a normal title or page text is the
  service's writing too (the wrapper is `shared/core/outside-text.ts`, the one standard every outside source uses). A plain id (`EXTERNAL_ID_RE`) stays plain unless `outside: true`. Inside the wrapper
  `【` `】` become `〔` `〕`, so no text closes it (`wrapper-spoof` flags a try), and a text is cut at
  `CALL_TEXT_MAX` (20 000), saying so. A list's `next` only in `CALL_CURSOR_RE`, else null and counted. A page's
  `cite` link only when https on the declared host and its default port, no user, ≤ 2000 as handed on (encoded); the field it came from is not also handed
  on. A sensitive field reaches only whoever passes the `who` of the call declaring it. **Nothing of an answer
  is stored**: not in the ledger, an operation row or the log.
- **A failure** is `{ outcome: 'failed', failure, code?, details }`: `failure` is a core class, from `errors.map` for
  the answer's top-level `code` (a plain word, else none), else by status (401 / 403 permission, other 4xx
  bad-input, rest temporary); `details` the same shape as the account's (`reason: 'call'`).
- **Diagnosable without leaking**: a failed account check or call logs one line, `[plugins] <account-check |
  call> failed: company=<id> plugin=<id> kind=… status=… cause=…` — the stage, the status and fixed words,
  never a body, a header value or the key. Test: `plugin-calls.test.ts` 「an account check refused in front
  of the service says 403…」 and 「a refusal in front of the service is a failure with its stage and status…」
  (the fake portal's `failNext({ status: 403, gateway: true })`, an HTML 403 like a load balancer's;
  mutation-checked: details, status, sentence, log).
- **`plugin_access_log`** (company handle): one line per read that went out (`onSend`), however it ended — a
  read stopped before its next attempt too (`status: stopped`); nothing went out, no line. Member, actor kind,
  the AI's conversation and run (a person's row keeps none: their app's conversation id is self-reported), call, `refs` `{ input, returned, more }`: the plain id inputs (`kind: id`, `class:
  normal`), and the ids handed back (`pointersOf` over a list's entries or a single answer: each `keep: pointer`, not sensitive, plain-id value, ≤ 200,
  `more` past that) — so it answers who read whom; never a search word, an answer or a key. Written before the
  answer is handed back: a read that cannot be logged is not shown. Append-only: triggers refuse UPDATE, and
  DELETE of a row under a year old while its company exists (archiving a company still cascades). Rows go
  after a year, by a daily job (`lib/plugin-access-log-retention.ts`, as mail bodies'). `GET access-log` pages
  newest first: `?limit=` ≤ 200, `?before=` the previous page's `next`. An AI's read also goes to the AI
  action log (`recordServerEvent`).
- **The relay is closed**, reads too, by the **package on the company's shelf** (not by an install), by its
  service id and by its host (case-insensitive): `relayPolicy` answers `closed` and the relay 403
  `ACB_CLOSED_TO_RELAY` for anyone, nothing sent — also for a generic service written before the package
  reached the shelf, or under another id at the same host; `PUT /broker/relay-services/:service` is 409
  `SERVICE_CLOSED_TO_RELAY` by service id or host. No read scope is seeded or needed to turn it on.
- **The app**: `pluginCallToolSpecs` (`client/electron/records/tools.ts`), one read tool per call, a document
  one per part (`<plugin>__<call>_<part>`), for every agent; `cursor` only where the listing has one
  (`PluginAiCall.cursor`) and in `CALL_CURSOR_RE`. Listed only when the member's AI passes `who` now
  (`plugins.useCallAccess`) and the step allows it; the gate still decides each call.
- Known gap: the practice redirect checks the usual credential headers only, so a key in a custom
  `auth.header` is not checked for being a practice key there.
- Test: `tests/integration/plugin-calls.test.ts` against the fake portal, `tests/unit/plugin-call-answer.test.ts`,
  `plugin-schema-migrations.test.ts` (the log on an existing database), permission matrix rows + `CROSS`,
  `client/tests/plugin-tools.test.ts`. Mutation-checked with the survivors named in the PR.

- **A released app** keeps working: `pluginsFor` lists a contract-3 business plugin, the fingerprint
  matches, and its older `parsePluginManifest` does not know contract 3, so `screensOfPackage` shows
  no screens for it until the app is updated.
- **The practice service**: `server/tests/fakes/portal/` (`pnpm fake:portal`, staging port 14013) behaves as
  a contract-3 service must, and holds a client to it (actor header on every call, search by POST, flat
  errors, `{id}` an `EXTERNAL_ID_RE`). Faults: a 429 with `Retry-After`, an undeclared field, an
  instruction-like name; `requireUserAgent` (on in `plugin-calls.test.ts`) refuses a request without a
  `User-Agent` with an HTML 403, as the load balancer in front of a real service did. A real service's host, base path and paths are never in this repository: the
  private kit config's `portal` line gives them (`ACB_FAKE_PORTAL_HOST` / `_SERVICE`, `FAKE_PORTAL_BASE_PATH`,
  `FAKE_PORTAL_ALIASES`); without it the fake stands in for the fixture's made-up host.
- Test: `tests/unit/plugin-contract-v3.test.ts` with `fixtures/plugins/sample-portal` and
  `sample-portal-care`.

## Browser connectors (contract only; `plugin-browser-declaration.ts`, 2026-11-20)

A third kind of connector for 「ブラウザ操作」 (`agent-browser.md`): the chat AI operates an
admin-approved site in the app's browser window **only through per-site operation types**, never
free clicking. Still data only (owner decision 2026-11-21, design memo §24): what confirms the target,
the account and the state on the page is a reviewed **checker** (today in the app,
`client/connectors/<site>/`, handed to the core by the composition root; `agent-browser.md` "The
checker"), named by `checker`; the declaration fixes what a plan names, the only write requests a
type may send and what the target must show afterwards (`expect`). Planned (design memo §25): checkers
run isolated and signed and come with their declaration from the shelf — "a package is data only"
becomes "the declaration is data only; a program is only a signed checker in an isolated place".

```yaml
id: lstep
version: 0.1.0
label: Lステップ
contract: 1
browser:
  host: manager.linestep.net                 # exact (normalizeBrowserHost, the very spelling), no *.
  asset_hosts: [d1nhtjid4lgi9y.cloudfront.net, profile.line-scdn.net]   # exact, never the operated host
  account: { label: LINE アカウント }          # required once a type writes: a plan is bound to one account
  operations:
    reminder_step_template:                  # ^[a-z][a-z0-9_]*$, ≤ 30 types
      label: リマインダの段のテンプレートを付け替える   # one line, ≤ 60
      effect: write                          # read | write | delete (the site's level caps it: levelAllows)
      checker: lstep.reminder_step           # ^[a-z0-9_]+\.[a-z0-9_]+$ (the app checks it exists); `adapter` is refused with that reason
      shared: 全部の回で共有のリマインダです。ほかの回でも、この段をまだ迎えていない人に届きます（もう過ぎた人には届きません）。   # optional note, ≤ 200: a warning, blocks nothing
      irreversible: false                    # true: one more confirmation right before the step (never on a read; required on a delete)
      target: { reminder: id, step: id }     # what identifies the thing; never empty; id | text, ≤ 10
      change: { template: id }               # the values the plan sets (none on a read)
      writes:                                # 1–5 on write / delete, none on a read
        - method: POST                       # POST | PUT | PATCH; DELETE only on effect: delete; never GET
          path: /line/episode/step/pack/template   # fixed: no scheme, host, query, fragment, placeholder, // or ..
          encoding: form                     # form (default) | json (a flat object)
          body: { content_id: "{step}", template_id: "{template}" }   # the site's real form names the step only
          ignore_body: [_token, _lm_user_id] # keys that may come with any value (CSRF / session), ≤ 10; never _method
      expect:                                # 1–5 on write / delete, none on a read
        - { list: templates, add: "{template}" }   # or remove: "{name}"; exactly one, one whole plan field
      lock: { kind: lstep.reminder_step }    # required on write / delete, refused on a read: the server's target lock kind
      delivers: none                         # required: none | scheduled | immediate | unknown (reaches people at once?)
      facts:                                 # what the checker reads for a plan (≤ 20); a write needs account (required)
        account: { required: true }          # required: no plan without it; complete: true = read whole
        state: { required: true, complete: true }
```

- **A browser connector is `browser` and the common keys only** (role `connector`, `PluginManifest.browser`;
  `service` empty). `service` with `browser` is refused; every API connector, business, contract-3 or
  flow key is refused with 「ブラウザのつなぎ先には書けません」. Unknown keys at every level make it
  unusable, as everywhere.
- **A body value** is a literal (one line, ≤ 200, no `{` `}`) or exactly one `{name}` of the type's
  target / change — never text around a placeholder. Each write names at least one target field,
  and every **change** field appears in some write: the runner holds each request to the plan. A
  target field may stay out of the requests (2026-11-20, Lステップ: the request names the step, not its
  reminder) **only when the type's checker confirms it on the page**: the parser cannot know checkers,
  so the app's runner refuses a plan whose type has a target field in no write that its checker does
  not list in `confirms` (`targetFieldsOutsideWrites`; `agent-browser.md` "The runner").
  `matchDeclaredWrite` never covers such a field, and no page-side write is decided by it: during a
  run the window refuses every write of the page (`decide: () => false`).
  `_method` (any case) is refused as a body key and in `ignore_body` (a method override).
- **`expect`** (what the target must show after the writes; required on write / delete, refused on a
  read): 1–5 entries, each `{ list, add: "{name}" }` or `{ list, remove: "{name}" }` — `list` a plain
  name, the value exactly one field of the type's target / change. Three shapes only (something
  added, removed, or one of each: a replacement), closed choices with no condition or computation
  (owner rule §8-1); a change they cannot say belongs in the checker, never in a new key.
  `expectedAfter(before, operation, values)` applies them in order to the state the person saw (a
  removal takes one copy; one of a value the list does not hold → null, and the runner stops before
  writing).
- **Plain text** (`label`, `shared`, the account's `label`, literals, a plan's `text`) has no control
  characters, bidirectional marks / overrides / isolates or zero-width characters (U+061C,
  U+200B–U+200F, U+202A–U+202E, U+2066–U+2069, U+FEFF).
- **`lock`, `delivers`, `facts`** (PR 6a, design memo §30.6; `agent-browser.md` "Plans, executions,
  permits and locks"): `lock.kind` is `<site>.<thing>` (`BROWSER_CHECKER_RE`) — the server's target
  lock key is built from it and the type's target fields; `delivers` says whether the write reaches
  people at once; `facts` names what the checker reads for a plan, each `{ required, complete? }`
  (booleans, nothing else), and every name must be known to the facts version's schema for the
  type's checker (`shared/core/browser-plans.ts`; the approved list's script refuses otherwise). A
  write / delete type without `lock`, without `facts.account` required, or any type without
  `delivers` is refused, with the reason. **The first version runs** only `delivers: none` — or
  `scheduled` (6b-2a: it reaches people only on the target's own schedule, never anyone already past
  it, reviewed with the connector) when `facts.schedule` and `facts.templates` are `required` and `complete` —, not
  irreversible, exactly one write, not delete, and with a `shared` note unless `facts.shared_with` is
  declared required (optional or not declared: the card's warning then stands in for who else uses the target)
  (`browserFirstVersionProblem`, asked by the server).
- **`explore`** (6b-1, design memo §33 2-2; `browser.explore`, optional): the pages the operator AI may
  ask the app to read during the preview, ≤ 10, each `{ label, path, query?, pages?, reader, no_side_effects:
  reviewed }` — a path of literal segments and whole `{name}` segments (no fragment, `..` or `//`); an
  optional `query` (§33 decision 6, 2026-11-22), an ordered list of 1–5 `{ name, value }`: `name` a
  letter then letters / digits / `_` (never `_method`), none twice in any case; `value` a fixed literal
  of `[A-Za-z0-9_.~-]` (≤ 64, nothing to encode) or exactly one `{name}` — never free text or text around
  a `{name}`. The `{name}`s of path and query: ≤ 5, none twice, filled only with plain ids a reader took
  out of an earlier page (`explorePath`, which builds `path?name=value&…` in the declared order; the app
  reads exactly that address, `agent-browser.md` "The read session"). An optional `pages: { param, max }`
  (design memo §38, 2026-11-22) makes it a paginated list the app — never the AI — reads page 1, 2, … in
  order: `param` a query name not in `query` (in any case; counted in the 5), `max` an integer 1–10; the
  app appends `param=<n>` last, only 1..max, and only a JSON reader may serve it (`agent-browser.md`
  "Paginated reads"). `reader` a reviewed reader
  `<site>.<thing>` (code in the app's connector folder, of a page or of a JSON answer); without the
  reviewed mark that reading it changes nothing on the site, the declaration is refused
  (`agent-browser.md` "The operator and the preview").
  ```yaml
  explore:
    reminders:
      label: フォルダの中のリマインダ
      path: /api/episodes
      query:
        - { name: group, value: "{group}" }
      pages: { param: page, max: 10 }       # the app reads …&page=1, …&page=2, … up to last_page (≤ 10)
      reader: lstep.reminders
      no_side_effects: reviewed
  ```
- **`login_helpers`** (2026-11-23, `agent-browser.md` "Login helpers"; optional): hosts a person's login
  on the site needs (a CAPTCHA), ≤ 5 `{ host, path_prefix, frame?, post? }` — an exact host, never the
  operated host or an asset host, once each; `path_prefix` whole plain segments, starting and ending with
  `/` (never `/` alone; no `.` / `..`, `//`, `%`, `?`, `#`; ≤ 100); `frame` / `post` booleans (absent =
  false). The window lets them through only while the person operates it, never while the AI does.
  ```yaml
  login_helpers:
    - { host: www.google.com, path_prefix: "/recaptcha/", frame: true, post: true }
    - { host: www.gstatic.com, path_prefix: "/recaptcha/" }
  ```
- **`ignore_body` is trusted**: whatever it names passes with any value. A reviewer checks that each
  entry is a CSRF / session field and nothing that changes what the request does.
- **`effect: delete` requires `irreversible: true`** (the person confirms right before the deletion).
- **`matchDeclaredWrite(operation, plan, request)`** — the guard that stops an approved save from
  becoming a broadcast. The plan must fit the type (`browserPlanProblem`: exactly its fields; `id` =
  `^[A-Za-z0-9_-]{1,64}$`, `text` 1–2000 characters without control, bidirectional or zero-width
  characters but newline / tab, a target's `text` without leading or trailing whitespace), then: no
  method-override header (`X-HTTP-Method-Override`, `X-HTTP-Method`, `X-Method-Override`, any case)
  or `_method` body key; exact method and **raw on-the-wire path** (no percent-decoding or
  normalization; the path without its query); **no query** (no declared write has one yet); the body
  as **ordered string pairs for both encodings** (anything else — an object, a number, an array, a
  missing value, in an ignored field too — is `body-shape`); the request's encoding equal to the
  write's; every declared body key present with its literal or the plan's value, no other key but that
  write's `ignore_body`, no repeated key. Answers `{ match: true, write }` or the reason (`plan`,
  `method-override`, `not-declared`, `query`, `body-shape`, `encoding`, `repeated-key`, `missing-key`,
  `wrong-value`, `extra-key`) with the key name — never a value.
- **The runner's side** (`agent-browser.md` "The runner"; this module keeps no state):
  - every request to the operated host that is not GET / HEAD goes through `matchDeclaredWrite`;
    WSS to the operated host is refused unless an operation type declares it (none can yet);
  - it reads the encoding from Content-Type and refuses anything but form / JSON or a charset other
    than utf-8; it parses JSON with duplicate-key detection into pairs (`JSON.parse` keeps only the
    last copy) and refuses a JSON body that is not one flat object of strings;
  - it lets **each declared write of an approved step through at most once**, counted by the
    returned `write` index (a replay of the same request is refused);
  - the adapter confirms the target is **one existing item** before the write (an id like `0` or
    `-1` is never "all").
- **`browserOperationsAllowed(browser, settings)`**: the company's setting (`browser-operation.ts`) on,
  the operated host one of its sites, each type's effect within the site's level; the rest come back
  with `off` / `site-not-allowed` / `level`. The asset hosts are the declaration's alone since plan B
  (2026-11-23; `agent-browser.md` "Asset hosts"): the company's list is a developer setting and plays no
  part here.
- **`asset_hosts`**: ≤ 10 (`BROWSER_DECLARATION_LIMITS.assetHosts`), exact hosts in their very spelling,
  never the operated host or a login helper's host, once each; the window's only parts hosts for the site
  (GET / HEAD of scripts, styles, fonts, images, in both modes).
- **Not on the shelf yet**: the shelf refuses a package with `browser` (「a browser connector (browser) is not
  used yet」, `services/plugin-shelf.ts`), so no company installs it, `pluginsFor` never lists it and no
  app fetches it; `combineUse` refuses one, so no business plugin uses it. A released app's older parser
  does not know `browser` (an unknown key: unusable). The current declaration (`lstep@0.6.3`, 「リマインダの段に
  テンプレートを足す」; 0.6.3 adds the web fonts to its `asset_hosts`; 0.6.2 adds its `login_helpers`, below; 0.6.1 adds the reads `GET /api/episodes/{reminder}` and `GET /api/episode-steps/{step}` for the step and its timing text, design memo §39, §40) ships **inside the app** with its checker (`client/connectors/lstep/`),
  parsed by `parsePluginManifest`; the runner exists but nothing starts it. The server accepts plans
  only for a combination listed in `shared/browser-connectors/approved.json` (the declaration's text
  with its hash, the site folder's hash, the facts version; `agent-browser.md` "Plans, executions,
  permits and locks"); nothing in the app registers one yet.
- Test: `server/tests/unit/plugin-browser-declaration.test.ts` (the example, every refusal, every
  mismatch reason, `ignore_body`, `expect` and `expectedAfter`, the setting, `levelAllows` with an unknown effect), `browser-plan-rules.test.ts` (`lock`, `delivers`, `facts`, the first version's rule), `plugin-shelf.test.ts` (refused on the shelf) — each
  guard mutation-checked.

## Handing packages to the app (plan C2 「配る道」)

- **The policy lists them**: `GET /me/agent-policy` (`services/agent-policy.ts`) carries `plugins:
  [{ id, version, fingerprint, use }]` (`DistributedPlugin`, `shared/types/plugins.ts`) from
  `services/plugin-distribution.ts` `pluginsFor`: every **contract-2 business plugin the company
  turned on** whose package may be used now — on the shelf for this company, not stopped by the
  operator, the fingerprint (v2) the company chose — as `current`, plus older versions some work is
  pinned to as `pinned` (§5-9; the `pinnedVersions` dependency, bound to C5's stored pins of open work, `plugin-steps.md`:
  listed only while on the shelf with the pinned fingerprint). **The operator's stop overrides
  pins** and turning the plugin off lists nothing. Contract-1 packages and connectors have nothing
  for the app. The list is in the policy's version (ETag), so a change reaches the apps by the push
  channel: `routes/plugins.ts` announces after an install / version change and on / off; the
  operator's stop file is read on every answer (an app sees it at its next refresh, ≤ 60 s).
  `agentPolicy.usePlugins` is bound once in `composition/plugins.ts`; `policyFor` is async.
- **The package route**: `GET /api/companies/:companyId/plugins/:pluginId/package/:version` — any
  member, only a version `pluginsFor` lists now (else the same 404 `PLUGIN_NOT_FOUND` as nothing;
  another company's package never); the files are read from disk again (`PluginShelfSource.files`,
  the shelf's own rules) and handed out only when their v2 fingerprint is still the listed one (else
  409 `PACKAGE_CHANGED`). Answer `PluginPackageDownload`: every file as base64, `signature.yaml`
  too (not verified yet).
- **The app** (main only; no renderer channel until the stage-2 IPC files are free):
  `features/plugins/fetch.ts` fetches with the member's session and keeps a package only when
  every path is a package path (`isPluginPackagePath`, `shared/core/plugin-package-paths.ts`) and
  the files' v2 fingerprint (`pluginFingerprintV2`, the server's computation) equals the one **the
  policy** listed — never the answer's own. `features/plugins/store.ts` writes it to
  `<userData>/plugins/.incoming-…` and moves it to `<userData>/plugins/<id>@<version>/`; it removes
  a folder no company of any account on the computer lists any more, and a kept folder whose
  listed fingerprint changed and could not be fetched again. `index.json` there: what each account ×
  company listed, and the fingerprint each folder was verified against. Wired in
  `features/agent-control/wire.ts` on the policy store's `onPolicy` (each answer, 304 included);
  an answer without `plugins` (an older server) or with a malformed one changes nothing
  (`client/shared/plugin-packages.ts`). `pluginPackages.folderOf(company, id, version)` is what C5
  runs steps from.
- Tests: `server/tests/integration/plugin-distribution.test.ts` (what is listed and to whom, the
  files and their fingerprint, 404 for anything not listed, the stop, a replaced package, pins, the
  type-extension conflict), `client/tests/plugin-packages.test.ts` (strict parse, paths and the
  policy's fingerprint, the session header, keep / remove across companies, nothing unverified
  kept), permission matrix row + `CROSS` — each guard mutation-checked.

## The Skill shelf (「会社の Skill」, owner decision 2026-11-07)

A company **without the shared company folder** (`folderKind: 'none'`) has no `.claude/skills/`,
`CLAUDE.md` / `AGENTS.md` or `.claude/rules/` to sync, so its Skills, AI instruction texts and rule
files are distributed from the server on this same path. The server stores and checks; it never
runs what it stores. A company with the folder is unchanged (it keeps sharing them by sync): every
shelf endpoint answers it 409 `SKILL_SHELF_NOT_HERE`.

- **Model** (`shared/core/skill-shelf.ts`, tables `shelf_items` / `shelf_versions` /
  `shelf_history` behind the handle's `skillShelf`, `adapters/sqlite/skill-shelf.ts`): one item per
  place (company or one department; a department holding items is not deleted: 409
  `SHELF_ITEMS_INSIDE` with the count, `services/departments.ts` `checkDeletable`, owner decision
  2026-11-08 — take them off and remove them first) × kind (`skill`,
  `instructions` — one per place, name `instructions`, stored as `CLAUDE.md`; Codex gets the same
  text —, `rule` — `<name>.md`) × name (`isValidShelfName`: the skill folder rule, ≤ 64). Every
  distinct content is a **version** = sha256 of `shelfListing` (`<sha256 of the file> <path>\n`,
  sorted): stable, the same in the app, so it can pin a Skill the way a git tree id does
  (scheduled jobs pin one since B PR 5a, `jobs.md` "A Skill from the shelf", through `jobSkill`; plugin steps' company
  Skill: not yet). The item's `current_version` is what is handed out
  (null = taken off); every other version is kept until an owner/admin removes it (below).
- **Routes** (`routes/skill-shelf.ts` → `services/skill-shelf.ts`, contract
  `shared/types/skill-shelf.ts`, any member): `GET /skill-shelf` (items of places the caller
  reads, with `canChange`), `POST /skill-shelf` (publish: a Skill as `files: [{ path, base64 }]`,
  a text as `text`, with `expectedVersion`), `GET /skill-shelf/:itemId/versions`,
  `GET …/versions/:version` (the files; re-hashed on the way out, 409 `SHELF_CONTENT_CHANGED`),
  `POST …/restore { version, expectedVersion }`, `POST …/unpublish { expectedVersion }`,
  `GET /me/skill-shelf` (what the member's app places: current versions of every place the member
  reads — the same `reads` as every other shelf answer, `resolveAccess`: a department's people, its
  groups, people named on it; owners/admins every place —, and `skillPublishing { company,
  departmentFolders }`: where they may publish a Skill, asked of `problems` itself without the
  files, departments they read only); owners/admins only: `DELETE …/versions/:version`
  (an old version, never the current one — 409 `SHELF_VERSION_IS_CURRENT`; history action
  `remove-version`) and `DELETE /skill-shelf/:itemId` (an item taken off, with its versions and
  history — 409 `SHELF_ITEM_PUBLISHED` otherwise); others 403 `SHELF_OWNER_ADMIN_ONLY`.
- **Checks are the push checker's, asked of the place path** (`shelfPlacePath`:
  `<department>/.claude/skills/<name>/<file>`, `<department>/CLAUDE.md`,
  `<department>/.claude/rules/<name>.md`; no prefix for the company): `shelfChangeProblems` with
  `isAgentConfig` (owner/admin only — e.g. `.mcp.json` inside a Skill folder),
  `mayChangeInstructionFile` (a department's managers inside it; the company's: owner/admin only),
  `mayChangeSkillFile` (managers, 「Skill を直せる人」 / 「全員が直せる」) and the auto-run parts
  (`shared/core/skill-autorun.ts`, the one copy the push checker also uses: owner/admin only), plus
  the write check of the place (`resolveAccess(...).write`: a list grants no folder access) and the
  secret patterns (`shared/core/secret-patterns.ts`, also the push checker's). Restore runs the
  same checks on the restored files, secrets included; unpublish runs who-may-change without the auto-run check (a
  deletion in git). 403 `SHELF_NOT_ALLOWED` lists each file with `owner-admin-only` /
  `not-allowed` / `autorun` (+ findings) / `no-write`.
- **Upload rules**: paths relative, NFC, no empty / `.` / `..` segment, no character a Mac or
  Windows disk refuses, no trailing dot / space or device name, ≤ 10 deep, ≤ 300 long; no two
  paths a disk folds together, no file that is also a folder (`SHELF_BAD_PATH`); `SKILL.md` at the
  top; ≤ 200 files, 2 MB a file, 10 MB a Skill, 256 KB a text, 500 MB a company (all versions,
  checked inside the publish's write transaction; content already stored takes no more room;
  owners/admins make room by removing old versions);
  codes `SHELF_BAD_KIND`, `SHELF_BAD_NAME`, `SHELF_NO_SKILL_MD`, `SHELF_TOO_MANY_FILES`,
  `SHELF_FILE_TOO_LARGE`, `SHELF_TOO_LARGE` (also the route's 413), `SHELF_EMPTY_TEXT`,
  `SHELF_BAD_CONTENT`, `SHELF_SECRET_DETECTED`, `SHELF_COMPANY_FULL`, `SHELF_BAD_VERSION`.
- **No outputs in a Skill** (owner decision 2026-11-10): a Skill holds its procedure, tools,
  references and templates; what it produced (a proposal, a report, one run's CSV) belongs outside
  it, and SKILL.md says where — a Skill is handed out to everyone who reads its place, so an output
  inside it reaches people it was never meant for. `outputLikePaths` (`shared/core/skill-shelf.ts`;
  a flag, not a security boundary, kept small): everything under a folder **directly** in the Skill
  named `output(s)`, `result(s)`, `成果物`, `出力` (not `out` / `dist` / `generated` / `export`: tools use them)
  (`lookalikeKey`: case and width folded; deeper, e.g. `scripts/output/`, is a tool's own), and a
  `.pdf` / `.docx` / `.xlsx` / `.pptx` at the Skill's top (in `references/` or `templates/` it is
  material). Publishing a Skill and sending a request with such files → 400 `SHELF_OUTPUTS_INSIDE
  { paths }` (the sender's own paths), whoever sends it, nothing stored: the app asks first and
  leaves them out, so only an older app or a hand-made call meets it (its `error` is a sentence an
  older app shows as is). 公開する of a request kept with them (sent before this rule) answers the
  same unless sent with `withoutOutputs: true` (外して出す): then the published version leaves them
  out (the request's version is still checked on the files as kept). Restore and unpublish are not
  checked (versions already handed out; nothing new spreads). Sync of a company with the shared
  folder is untouched: this is the shelf's publish-time check only. Tests:
  `server/tests/unit/skill-outputs.test.ts`, `skill-shelf.test.ts` 「what a Skill produced…」,
  `skill-shelf-requests.test.ts` (sent with outputs; 「a request kept with outputs…」) — mutation-checked.
- **Concurrency**: publish / restore / unpublish compare `expectedVersion` with the current one in
  the write's transaction; someone first → 409 `SHELF_VERSION_CHANGED { currentVersion }`. The same
  content as the current version changes nothing (`changed: false`).
- **No leaks**: an item of a place the member cannot read (a department restricted to a group or
  people, `server.md` "Groups") is left out of every list, and its versions, files, restore and
  unpublish answer exactly as an item that does not exist (404 `SHELF_ITEM_NOT_FOUND`); publishing
  to such a department answers as a missing one (404 `SHELF_PLACE_NOT_FOUND`); another company's
  item is one that does not exist.
- **Requests to publish a Skill** (「会社に出してほしいと頼む」, owner decision 2026-11-09; table
  `shelf_requests`, one row per member × place × name — a new request replaces their earlier one,
  always under a **new id** —,
  files kept only while pending, the row going with its department): `POST /skill-shelf-requests
  { departmentId, name, files }` (any member) — the place must be one they read (else 404
  `SHELF_PLACE_NOT_FOUND`); someone who may publish there gets 409 `SHELF_REQUEST_NOT_NEEDED`; the
  upload rules and secrets as publishing (`parseShelfContent`, `secretsIn`), and what only an
  owner/admin may publish (`shelfRequestProblems`: agent config, auto-run parts) refused when sent
  with publishing's 403 `SHELF_NOT_ALLOWED`; ≤ 5 pending per member, ≤ 50 and 100 MB pending per
  company, counting only requesters who are still members (`SHELF_REQUEST_LIMITS`, checked in the
  write: 409 `SHELF_REQUEST_LIMIT`). **Who sees
  one**: its sender and those who may publish a Skill at its place (`mayDecide`: the publish
  check without the files), and only while they read the place (`GET /skill-shelf-requests`,
  `GET /skill-shelf-requests/:requestId/files`, `MyShelfView.requests` for the app); anyone else — a
  department they cannot read included, its name never in the answer — gets the same 404
  `SHELF_REQUEST_NOT_FOUND` as for a request that does not exist.
  `POST /skill-shelf-requests/:requestId/publish { requestVersion, expectedVersion }` and
  `POST /skill-shelf-requests/:requestId/decline { requestVersion, reason? ≤ 200 }`: only who may
  publish there (the sender who may not: 403 `SHELF_REQUEST_NOT_DECIDER`), once (409
  `SHELF_REQUEST_DECIDED`). **What was looked at is what is decided** (review 2026-11-09: a sender
  could swap the files after review): `requestVersion` is the version of the files the decider was
  shown (`ShelfRequestView.version` / `ShelfRequestContent.version`); another one → 409
  `SHELF_REQUEST_CHANGED` 「お願いの中身が変わりました。もう一度中身を見てください。」; publishing checks it
  again inside the publish transaction (`ShelfPut.fromRequest`) and marks the request there, and
  declining in its UPDATE; the kept files must hash to that version and pass the upload rules again
  (`parseShelfContent`). 公開する runs the whole publish check again with the publisher's authority
  (a request kept before a rule changed is judged now) and `expectedVersion` like any publish; the history row keeps who asked (`shelf_history.requested_by`,
  `ShelfHistoryEntry.requestedBy`, `migrateShelfHistoryRequester`); the request's files go either way.
  No notice (知らせ are record notices, `notifications.md`): publishers see requests in the admin
  page, members their state in the app; the admin sends the version it listed, keys its files view by
  id + version and says so when the files are another version, and reads the list again when the
  files view finds the request sent again or decided. Tests: `server/tests/integration/skill-shelf-requests.test.ts`,
  `server/tests/unit/skill-shelf-request-publish.test.ts` (the check inside the publish transaction)
  (each guard mutation-checked), permission matrix rows + `CROSS`, `admin-contract.test.ts`.
- **Admin 「Skill」** (管理画面の整理 段5, owner decisions D1・D5・D6, 2026-12-04; was 「会社の Skill」): the menu shows it to
  owners / admins in every company, and to 部署の管理役 / 「Skill を直せる人」 only in a `none` company. In a company with the
  folder an owner / admin sees the note that Skills are shared by sync and made in the app; anyone else the lock (nothing
  asked). Owners / admins also get, in either kind of company, 「Skill を直せる人」 (`SkillEditorsCard`, moved from
  「フォルダ」, which keeps one line 「Skill を開く」 for owners / admins) and 「業務の手順」
  (`skill-shelf/business-step-skills.tsx`: each installed business's `steps` and their way — the business's procedure,
  not replaceable, or a company Skill — read only, 「変える」 to the business's 手順 tab (`?tab=steps`); a `works`
  procedure is never listed). Tests: `admin/tests/skill-shelf.test.tsx` (menu), `editing.test.tsx` (the card on 「Skill」,
  the line on 「フォルダ」, a manager asks nothing), `integrations.test.tsx` 「業務の手順」 — mutation-checked. A
  company-folder Skill list is stage 6 (D6).
- **The shelf's part of 「Skill」** (was 「会社の Skill」) (`admin/src/components/skill-shelf/`, menu for owners / admins /
  managers / 「Skill を直せる人」 (`skillEditing` of `/me/capabilities`) of a `none` company):
  **「公開のお願い」** (`shelf-requests.tsx`) on top, only while one waits that the caller may decide:
  who sent it and when, ［中身を見る］ (text files shown, others named), ［公開する］ (asks first; says
  when it replaces the current version, sent with that version) and ［見送る］ (optional reason ≤ 200);
  a 400 `SHELF_OUTPUTS_INSIDE` to 公開する asks 「成果物が入っていませんか？」 with the paths, ［外して出す］
  (sent again with `withoutOutputs`) or ［公開しない］ (nothing more sent; 見送る tells the sender);
  a version published from a request says whose request it was; list by kind with version, who, when; 「これまでの版」 and
  「この版に戻す」, 「この版を消す」 (owner/admin); 「配るのをやめる」; 「消す」 for an item taken off
  (owner/admin). Each of 「この版に戻す」, 「この版を消す」, 「配るのをやめる」 and 「消す」 asks first
  (`ConfirmDialog`); 「この版に戻す」 says everyone's app gets that version and the current one stays,
  to be put back from 「これまでの版」, or — on an item taken off, where it is reachable too —
  that handing it out starts again (`restoreDescription`; owner decision 2026-11-08). Publishing new content is the
  app's (no upload in the admin yet).
- Not yet: plugin steps pinning a shelf Skill by its version (they need the server's step-skill
  routes and pins to learn the shelf; `plugin-steps.md`).
- Tests: `server/tests/integration/skill-shelf.test.ts` (each role and kind, auto-run parts,
  concurrency, rollback, delivery scoping by department / restricted place / group — a group reader
  gets the place's Skill and text, out of the group nothing, no name, id or version leaks —,
  `skillPublishing` per role and equal to publishing's answers,
  refusals, the version's listing, git company refused — mutation-checked), permission matrix rows
  + `CROSS`, `server/tests/integration/admin-contract.test.ts`, `admin/tests/skill-shelf.test.tsx`.

## The Skill shelf in the app (`none` companies only)

`client/electron/features/skill-shelf/` (`client.ts` the calls and the check of what comes,
`store.ts` placing and the manifest, `ipc.ts` the two buttons), `client/shared/skill-shelf.ts`
(pure: the delivery answer, targets, sentences). In the app Skills stay **plain files**. A git
company never reaches any of it: the store knows a company only from
`companySetup:openWorkingFolder` (`attach`), and `skillShelf:*` refuse any other folder
(`ipc-skill-shelf.test.ts`).

- **When**: on opening the working folder, and at most every 5 minutes (`SHELF_POLL_MS`) when the
  AI policy answers (`agent-policy-store.ts` `onPolicy`: no timer of its own), and after a publish.
  A failed or unreadable list changes nothing (never read as "nothing delivered").
- **What**: company-wide items and those of **every department the member reads** (owner decision
  2026-11-08: a reader through a group or named on a read-restricted department gets its Skills,
  rule files and instruction text, as one who belongs does; owners/admins read every department).
  The app takes every department the server lists — the server's `reads` is the one decision —
  and `readShelfDeliveries` leaves out only a name or folder that could not be placed safely. No
  longer reading a department (out of the group, a rule changed) or 配るのをやめる removes the
  item at the next fetch, and its text no longer goes with a turn there. Claude Code and Codex are
  alike: in a department the member reads, both get its Skills (`.claude/skills` / `.agents/skills`
  there); in one they cannot read, nothing of it is placed and both see the company's only.
- **Check** (`verifyShelfContent`): paths by `shelfFilePathProblem`, no clash, sizes, `SKILL.md`,
  and the files' `shelfListing` hash equal to the version **the delivery list** named. Refused →
  nothing written, the last good copy stays.
- **Where** (`shelfTargets`): a Skill at `.claude/skills/<name>/` and `.agents/skills/<name>/`, at
  the working folder's root or in `<department>/`; a rule file at `.claude/rules/<name>.md`
  (likewise). Checked on CLI 2.1.319 / codex-cli 0.153.4: Claude Code walks up from its working
  directory (root Skills and rules work from a department folder; a department's Skills are listed
  from inside it). Codex in a folder without `.git` reads only the folder it starts in, so the store
  writes `.agents/.acb-root` (`SHELF_ROOT_MARKER`) and the chat starts Codex with
  `-c project_root_markers=[…]` for a working folder that has one (`projectRootMarker`). A thread's
  `config` moves AGENTS.md but not `skills/list`: it has to be the process's `-c`.

### Department Skills in a consultation (B1, 2026-12-02)

An ordinary consultation works at the company root (every folder alike), and Claude Code
lists only the Skills at or above its working folder: a department's `.claude/skills` would be listed only from inside it.
So the consultation hands the agent its departments as `--add-dir` folders (Claude Code 2.1.334 checked: they list the
folder's Skills, commands and subagents, and of its `.claude/settings.json` only `enabledPlugins` /
`extraKnownMarketplaces`; never its permissions, hooks or MCP — all of these are company-reviewed files, `skill-files.ts` /
`agent-config.ts`). Reading and writing do not change: the folders are inside the working folder already.
- **Which**: the department shown and the member's own (所属, `useTodayFolder`'s `myDepartmentIds`, from the one copy per account × company: `affiliationStore.ts`),
  shown first, each once, at most `SKILL_DEPARTMENTS_MAX` (8) — never every department they read: look-alike Skills of other
  teams would line up (`client/shared/department-skills.ts`, the one rule; the request's `skillDepartments`, built by
  `chatRequestBody.ts`). A consultation's own window sends only its shown department (it has no 所属, as no `todayFolder`).
- **Main trusts none of it** (`features/chat/department-skill-folders.ts`, injected as `departmentSkillFolders`): a valid
  department folder name, a consultation whose working folder is the company root itself, and `<root>/<department>/.claude/skills`
  a real folder reached through no link at all (its real path, NFC, exactly where it is named), never a department this PC
  left out (`notDownloadedFolders`: an ignored file still on disk there does not count); anything else is left out
  without a word and the consultation goes on. Since this, a department's `enabledPlugins` / `extraKnownMarketplaces` reach
  its members' consultations at the company root too (owner/admin-only files, `agent-config.ts`).
- **Never**: an unattended step (its read places only, `unattended.readDirs`), a narrowed conversation (とまり:
  `narrowed-turn.ts` drops `skillFolders`; Claude also ignores it for `ownTools: 'read'`). Codex ignores the field today.
- An added folder's CLAUDE.md / rules would load only with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`: Claude's turn never
  takes it from the member's shell.
- Tests: `client/tests/department-skills.test.ts` (names, links on the way, another working folder, the body, Claude's
  `additionalDirectories` and env), `client/tests/tomari-tools.test.ts` (とまり) — mutation-checked.
- **Measured 2026-12-12** (Claude Code 2.1.346, codex-cli 0.167.0, a scratch repository; design memo 2026-12-11 §7): the
  Skill tab's 実行 sends `/<folder name>` only (`useSkillsTab.ts`), and the provider hands it to Claude as text (not the
  CLI's slash command), so Claude's `Skill` tool resolves the name. Same name at the root and in an added department →
  **the root's runs** (always); same name in two added departments → **the first `--add-dir` runs** (the shown
  department before 所属); the raw CLI slash command with two added folders finds neither. A Skill deeper than a
  department (`<dept>/<sub>/.claude/skills/x`) is **not found** unless its own folder is added; added, it runs. Codex
  gets no department folder and, in a company with the shared folder, no `.agents/skills` at all (only the shelf writes
  them): `/<name>` is plain text, and it may search the files or ask what it means. Hence "The chosen Skill" below.

### The chosen Skill (design memo 2026-12-11 §3-4, step 3 「部署の切り離し」)

- The request may name the Skill to run by its place: `skill: { path }` (`ChatRequestOptions`, company-relative
  `<place>/.claude/skills/<name>`, the root's `.claude/skills/<name>`; `client/shared/chosen-skill.ts` `chosenSkillPathOf`:
  NFC, plain folder names above it, at most `CHOSEN_SKILL_MAX_DEPTH` (8) of them). Additive: absent — every renderer
  released so far — the turn is exactly as before. **The Skill tab sends it** (step 7 「部署タブを外す」): ［実行］ runs
  `chat.newConsultation { message: '/<name> ', skill }` (`useSkillsTab` `executeSkill`, the place from
  `features/skills/model.ts` `chosenSkillOf`: the Skill's folder inside the company folder, NFC, else nothing sent); the
  consultation sends it with that first request only (`chatRequestBody.ts` `chosenSkill`). Typing `/<name>` sends none.
- **Main trusts none of it** (`features/chat/chosen-skill.ts`, injected as `chosenSkill`): an ordinary consultation
  (never an unattended step) working at the company root itself, `<root>/<path>/SKILL.md` a regular file reached through
  no link (its real path exactly where it is named), in no folder this PC left out (`notDownloadedFolders`, any depth).
  Anything else is no choice, without a word.
- **What the turn gets**: one line in this turn's words (`chosenSkillInstruction`, every agent alike — Codex has no
  department Skills): which Skill `/<name>` is, its `SKILL.md`, that a same-named one elsewhere is not it, and to read
  that file rather than call the Skill tool by name (which resolves by Claude's own order, above). For Claude the Skill's
  own folder is handed **first** among the `--add-dir` folders (a deeper Skill's folder too; a department already
  handed moves to the front, once), so its Skills are listed and it wins between added folders.
- Left as is: the root's same-named Skill still wins inside Claude's Skill tool; the line is what steers the AI there
  (instructions, not a hard switch). `skill-use-reporter.ts` still finds a Skill by name from the working folder.
- Tests: `client/tests/chosen-skill.test.ts` (the spelling; link, left out, another working folder, no SKILL.md; the
  turn's line and the folder first; an older request and a refused choice unchanged; the first request only),
  `src/features/skills/model.test.ts` (the place inside the company folder), `tests/ui/chat-panel.spec.ts` 「chat
  commands…」 — mutation-checked.
- **Instruction texts never become files**: `turn()` gives the company's text and those of the departments 所属
  decides (owner decision 2026-12-12: the clue's department when the member belongs to it, else all of theirs, none when
  not read — `tasks.md` "Each member's affiliation") to `chat-server.ts`, which adds it to the system prompt (`withShelfInstructions`) for every
  agent, but not to an unattended step (which loads no project instructions either), under a line
  saying it never outranks the app's rules and cut at 64 K characters (`boundedShelfPrompt`). One path for
  Claude, Codex and the API-key mode, no clash with the member's own CLAUDE.md / AGENTS.md, nothing
  on disk for the AI to change, no 32 KB cut-off of Codex's `project_doc_max_bytes`. Kept in the
  manifest for offline turns; re-hashed against its version when read. Rule files are files for
  Claude Code; an agent without `capabilities.ruleFiles` gets a list of them in the prompt.
- **Writing**: the item goes into the manifest **first** (`intend`), so a Skill half-placed, or an
  app killed mid-fetch, stays managed: guarded, tried again, removed when undelivered (otherwise
  the next sync would call it taken over and give it back). Then a Skill is written to `.shelf-<id>`
  beside `skills/` (in `.claude/` / `.agents/`: same disk, not read as a Skill) and renamed in; a
  rule file likewise over the old one. A target not managed is looked at again after the download.
  Failure or a crash leaves the last good copy (or nothing); leftovers are swept at the next sync.
  A link on the way (`.claude` → elsewhere) refuses the write; a removal never follows one.
- **Manifest** `<userData>/skill-shelf/<company>/<hash of the folder>.json`: outside the working
  folder so neither the AI nor a Skill's files can say what the app owns. Per company and folder,
  not per account (the next account's sync removes what it should not have); nothing is handed out
  to another signed-in account. An item read back must be what its name and place give
  (`wellFormed`): an edited `paths` is dropped, so removal stays inside the folder. **One folder, one
  company**: `companySetup:openWorkingFolder` refuses a folder another company uses
  (`takenByAnother`: this run, or a manifest from an earlier one), and `turn` / `managedPaths` are
  asked with the company.
- **The member's own**: whatever is at a target and is not in the manifest is theirs and is never
  touched. A different content = a **clash**: the item is placed nowhere (both agents see the same
  Skill), the panel says so (`SkillShelfMark`, 「会社と同じ名前」; a rule file by a line above the
  list, `SkillsResult.ruleClashes`). The same content as the listed
  version is taken over (a Skill just published, or a lost manifest) and, when it stops being
  delivered, given back instead of removed (`taken`).
- **A local change** to a managed target is a difference like any other: the next fetch puts the
  version back. One list says what is not content, for comparing and uploading
  (`isNotSkillContent`): sync's leftovers (`skill-leftovers.ts`: `node_modules`, `*.pyc`, `venv`,
  `.tool-output.log`…), `.git`, `.env*` (keys never go up). A lock file or a tool's `dist/` added to
  a Skill that did not have them (`isSkillArtifactPath`) is no change either, so running a tool
  never wipes the folder; a real new version does replace the folder, leftovers included.
- **Publishing** (`skillShelf:publish`, 「会社に公開」 on a local Skill at the root or directly in a
  department): the folder (no links, ≤ the limits) with `expectedVersion` = what the panel showed
  (null, or the version of the clash); the server decides, its sentence is shown as written
  (`shelfRefusalMessage`). The button is offered only where the last list's `skillPublishing`
  allows a Skill (`mayPublishShelfSkill`: the company root, or one of those department folders;
  kept in the manifest, absent or unreadable = nowhere; `SkillInfo.shelfPublish`; owner decision
  2026-11-08) — the notes stay, and the server still decides (auto-run parts are judged on the
  files). The department of a Skill folder is matched by `sameDepartmentFolder` (`pathKey`) for the
  button and for the publish's department lookup alike (`client.departmentId`), so the button never
  offers a publish that would answer 「この部署には公開できません」. 「自分用に直す」 stays open to
  everyone; only someone who may publish there is told of publishing (`shelfEditTexts`), and no
  text tells a member to delete a folder (owner feedback 2026-11-09: that way back scared people). A
  company Skill changes by **「自分用に直す」** (`skillShelf:editLocally`, `release`; the action was
  「手元で直す」 until 2026-11-09, identifiers unchanged): on this
  computer it becomes the member's own (mark `editing`, 「自分用に直し中」, kept even while unchanged;
  the `.agents/` copy goes), then 「会社に公開」 replaces the version they **started from** (`released`
  keeps it, a colleague's newer one → 409) and the next sync takes it over. With their copy deleted, the
  company's comes back. While it lasts the detail panel shows one card (`SkillDetailPanel`,
  region 「自分用に直している Skill」): 「この PC の AI だけが、あなたの直した版を使います。ほかの人には
  届きません。」, that company updates wait, then ［SKILL.md を開いて直す］, ［会社の版に戻す］ and, for a
  publisher only, ［会社に公開］.
- **「会社の版に戻す」** (`skillShelf:restoreCompany`, store `restoreCompany`), after a confirmation
  (`SHELF_RESTORE_CONFIRM`): only a Skill held by `released` at exactly that folder for the signed-in
  account (anything else → `SHELF_NOT_EDITING_MESSAGE`). A link on the way, or a link or a file at the
  Skill's place → `SHELF_RESTORE_PLACE_MESSAGE`; `.backups` a link or a file →
  `SHELF_RESTORE_BACKUPS_MESSAGE`; nothing changed either way. The member's folder is **moved whole**
  (one rename, never deleted, never uploaded: `.backups` is local only) to
  `.backups/<ts>_skill_edit/<the Skill folder's path>` with `_metadata.json` (`_2`, `_3` … when the
  name is taken); the folders made for it are taken away again (empty, only those) when the move
  fails. The hold goes and the handler asks the shelf at once (`syncNow`), then answers
  `companyVersion` from `restoredOutcome`: `back` (placed), `later` (no list answered or the version
  not fetched: 「次に受け取るときに届きます」), `not-delivered` (the last list no longer has it:
  `SHELF_RESTORED_GONE_NOTE`), `occupied` (something of the member's stands at its place:
  `SHELF_RESTORED_OCCUPIED_NOTE`); `shelfRestoredNote` gives the sentence. A working folder has no
  backups panel: the copy is reached with ［控えを開く］ (below; Finder hides `.backups`).
- A `released` place is read back only when `shelfPlaceOfSkillFolder` accepts it, and that needs a
  department folder to be a valid folder name: an edited manifest's `../.claude/skills/x` is dropped
  on load, so no sync or restore looks at it.
- **「会社の版が新しくなっています」** (owner decision 2026-11-09): while a Skill is held by `released`,
  a delivered version other than the one the member started from is kept as `released.newer
  { version, at }` (`at` = the item's `changedAt` in `GET /me/skill-shelf`) and shown on the card with
  its date (`shelfNewerText`; to a publisher also that 「会社に公開」 replaces it). It is never placed
  over their copy; 「会社に公開」 there sends `newer.version` as `expectedVersion` (they were told it
  replaces that one). Back at the version they started from, the notice goes.
- **「会社に出してほしいと頼む」** (`skillShelf:requestPublish`): offered on a local Skill and on one under
  「自分用に直す」 at a place that takes Skills where the member may **not** publish
  (`mayRequestShelfSkill`, `SkillInfo.shelfRequest.offered`); the same folder reading as publishing
  (`upload` in `ipc.ts`: no links, `.env*` / `.git` / leftovers left out, the limits, a delivered Skill
  refused); the server decides and its sentence is shown. The member's latest request for that place
  (`MyShelfView.requests` → manifest `requests`, `readShelfRequests` drops a place that cannot be
  named safely) is told on the card: 待っている / 公開された / 見送られた + reason (`shelfRequestStateText`).
- **「成果物が入っていませんか？」** (owner decision 2026-11-10, "No outputs in a Skill" above): `upload`
  reads the folder and, when `outputLikePaths` finds anything, sends nothing and answers
  `{ success: false, outputs }` (`SkillShelfSendResult`) to 会社に公開 and 頼む alike. The card shows the
  question with the paths (≤ 10, then 「ほか N 個」) instead of the buttons: ［外して出す］ calls the
  same channel again with `leaveOutOutputs: true` (those paths left out of what is sent),
  ［戻って直す］ sends nothing. **Only after the server took it** (publish or request; a refusal or
  offline leaves the files where they were) the files left out **move** (owner decision 2026-11-10,
  option A) to the kept copies, `.backups/<ts>_skill_outputs(_n)/<the Skill folder>/<file>` +
  `_metadata.json` (`store.keepAside` on `moveToBackup`, the one move 会社の版に戻す uses too: one
  rename each, never deleted, never sent; folders left empty inside the Skill go), and before the
  sync: so the folder is exactly what was published and is taken over as the company's instead of
  becoming a clash. **Never** make the comparison ignore output-like paths instead: a later company
  version would then replace the folder and lose them. The answer's `keptAside` (`KeptAside`,
  `shelfKeptAsideNote`): `all` 「外したファイルは控えに移しました。」 with ［控えを開く］; `some` (a move
  failed half-way: what moved is in the kept copy and its `_metadata.json`, the rest stayed) says
  exactly that, with ［控えを開く］; `none` (a link or a non-file on the way, `.backups` not a folder,
  the first move failing) says they stayed. Empty folders go with `rmdir` only, never a folder
  that still holds anything (`.env`, `.DS_Store`). The AI is
  told the same when it makes a Skill (`system-prompt.ts` スキル作成ルール: no outputs in the Skill
  folder, where they go written in SKILL.md). Tests: `ipc-skill-shelf.test.ts` (asked first; 外して出す
  → the stripped version delivered → the Skill is the company's, placed for the other agent, the
  moved files with their content in the kept copy; a refusal / offline moves nothing; 頼む moves them
  too; `.backups` a file → `none`, files in place), `client/tests/skill-shelf.test.ts` (a folder still
  holding `.env` / `.DS_Store` stays whole; a link or a non-file moves nothing; half-way → `some` with
  the metadata of what moved; 控えを開く the newest of `skill_edit` / `skill_outputs`),
  `tests/ui/skill-layout.spec.ts` (publish and request, both choices, the kept notice) — mutation-checked.
- **「AI と一緒に直す」**: on the editing card and a local Skill's card, `chat.newConsultation` with
  `shelfFixWithAi` (the Skill's folder, working-folder relative, in the first message; sent like a
  skill's 実行).
- **「控えを開く」** (`skillShelf:openBackup`): on a Skill with a kept copy — the edited copy 「会社の版に戻す」 kept, or the files 外して出す moved —
  (`SkillInfo.shelfBackup`), the newest `.backups/<stamp>_skill_(edit|outputs)(_n)/<the Skill folder>` is shown
  in Finder (`DesktopShell.openPath`); `latestBackup` takes only that name pattern, a Skill folder's
  place, `.backups` a plain folder and no link anywhere on the way (`SHELF_NO_BACKUP_MESSAGE` otherwise).
- **Use reports**: `shelfVersion` in `skill-use-reporter.ts`: the version in the `tree` field (64
  hex, the same validator), `dirty` when the files differ; a Skill not delivered is not reported.
- Tests: `client/tests/skill-shelf.test.ts`, `client/tests/ipc-skill-shelf.test.ts`,
  `codex-connection.test.ts`, `tests/ui/skill-layout.spec.ts` (each guard mutation-checked; 会社の版に戻す:
  only the held folder, another account, a link or a file at / on the way / at `.backups`, an edited
  manifest's `..` place, a taken backup name, moved not deleted, no empty folders after a failed move,
  each `restoredOutcome`; the newer notice and its clearing, the request marks and where 頼む is offered,
  `latestBackup`'s name pattern, newest first, links at `.backups`, the copy or on the way).

## What we say, and what we do not claim (review §12, owner-approved wording)

- "No program in a package": **no arbitrary code runs**; communication, authorization and
  secrets are restricted by the core. Not "isolated".
- "The hash fixes the content"; where a package comes from is guaranteed by deployment (who may
  write `PLUGINS_DIR`), not by the hash.
- `reaches: internal` = the call **writes the CRM directly**; effects through the CRM's own
  automation (workflows, notifications) are checked separately — not "no one outside is reached".
- Reading just before a write **detects known differences**; without a conditional update in
  the outside API, a change made after that read can still be overwritten (P6).
- After a lost answer we **compare the outside state with our stored evidence** and keep
  success / failure / unknown apart (P5 / P6) — not "we check whether it arrived".
- 「変更前の値を書き戻す」 **when its conditions hold**; downstream side effects are not undone (P6).
- Names needed for the work (a customer company in a deal title) are handled with permissions
  and kept on the server only — not "a company name is not personal data, so it is fine".
- The AGPL core and paid packages are **technically separated**; terms of provision depend on
  the actual setup and rights, not on this design.

## Owner rules (§8)

1. **The declaration does not grow into a language.** A system it cannot describe (computed
   values, unusual paging or auth) gets the future second kind of plugin (a program in an
   isolated place, 0.15), never conditions or expressions here. Adding a key to the declaration
   needs that argument first.
2. **Type names carry no layer** (`typeNameLayerProblem`): a name of several `_` words may not
   use `TYPE_LAYER_WORDS` (core, base, pack, industry, company, custom, official, plugin, …) nor
   the plugin's id; `deal` and a type simply called `company` are fine. So a type can move
   between core, industry pack and company without renaming records.
3. **Imported records create no files**: a business package's types must be `storage: server`
   (`validatePluginPackage`); the import itself (P5) is tested for it too.
4. **Company-specific packages are div's (FDE) work**: companies never upload declarations.
   `kind: company` needs `available_to: [<company id>, …]` (unique, 1–200); `kind: official` may
   have it. Absent = every company may use the package (`pluginAvailableTo`). A company-specific
   mapping or use of a connector is such a business package (its `available_to` on its own; the
   connector it uses may be official).
   The shelf filters with `pluginAvailableTo` (P4, below): a company not listed neither sees the
   package in any answer nor can install or enable it (`tests/integration/plugins.test.ts`,
   `tests/unit/plugin-shelf.test.ts`, permission matrix `CROSS`).

## Field policies (0.21)

- `auto` (write at once, undoable), `prior` (a person approves first — milestone 3 refuses and
  writes nothing; milestone 4 makes an approval request instead: `approvals.md`), `off`. The business plugin's `field_policy_defaults`; the company's mapping
  `policy` overrides; unspecified = `prior`; a field the mapping does not write = `off`
  (`effectiveFieldPolicy`, `effectiveOperationPolicy`).
- **Things are written automatically; people and money need approval** (owner decisions 2026-11-04 /
  2026-11-06, plan §14-27): an AI's change of a thing happens without asking, its assignee is told
  and offered ［元に戻す］ (`notifications.md` `ai_changed`); prior approval only for what reaches
  people, moves money or cannot be undone.
- **`stage` asks first only to or from a closing stage** (`CLOSING_FIELDS` in
  `plugin-declaration.ts`; replaces 節目4 §9 q2's "stage always asks first"): the stage may be `auto`
  (a default or the company's policy), written at once and undoable with 「変更前の値を書き戻す」 — but
  a write that moves it **to** one of the mapping's `closing_stages` (受注・失注) **or away from one**
  (reopening a won deal; undoing an approved close) is `prior`, approved by at least a department
  manager (`closingMoveFields` / `closingMoveProperties` in `plugin-policies.ts`, used by the run, the
  precheck before the send, the undo and `prepareApproval`; `approverFor`'s `closing`). **Judged on
  the outside property**: any written field whose outside property is the stage's, with a value the
  stage's `values` read as a closing stage, is the same move (div's 確度 on HubSpot's `dealstage`).
  **A mapping without `closing_stages`** cannot tell a closing move apart, so there the stage stays
  `prior` (the safest rule): `policy: { stage: auto }` is refused by `parsePluginMapping` (「受注・失注
  になる段階（closing_stages）を書くまで…」), and a default or stored `auto` is clamped to `prior` at
  run time (`effectiveFieldPolicy`), also for a field read from the same property. The package's
  `field_policy_defaults` may say `stage: auto` (its recommended mapping names the closing stages).
  The `auto` stage needs the admin's acknowledgement like any `auto` field. Tests:
  `tests/unit/plugins.test.ts` 「the stage may be automatic only with closing stages…」,
  `tests/integration/plugin-operations.test.ts` 「the stage moves by itself except to or from a
  closing stage…」 (route, AI token, the seam, reopening, undo, notice), `plugin-run-gate.test.ts`
  「a move to a closing stage in a step's run…」 — mutation-checked.
- **Who approves** a `prior` field or create (milestone 4, design §3-4 / §9 q3; `approverFor`,
  `shared/core/approvals.ts`): the mapping's `approval_by { <field or create op>: self |
  dept_manager | admin }`, else `DEFAULT_APPROVERS` (stage / confidence `self`, amount / closed
  `dept_manager`), else `dept_manager`; a create of a record `self`. The strictest field of a request
  wins; moving `stage` to one of the mapping's `closing_stages` needs at least `dept_manager`.
  `mayApprove`: a stricter role qualifies for a looser rule; a member alone only for `self`. The
  declaration still cannot name approvers (`approve` / `approver(s)` are forbidden keys there).
- **Judged on the outside property**: a written field's policy is at least as strict as that of
  every other field read from the same outside property (off > prior > auto), so an `auto`
  field cannot reach what a stricter one reads (`effectiveFieldPolicy`).
- **`auto` needs a recorded acknowledgement** (owner, 2026-10-31): saving (or restoring) a
  mapping in which a field would write automatically needs `acknowledgeAuto: [field…]` — the
  admin confirms 「この欄の変更をきっかけに動く HubSpot のワークフローがないか確かめました」
  (`outsideWords(…).autoAcknowledgement`, `shared/core/outside-words.ts`); else 400 `AUTO_NEEDS_ACKNOWLEDGEMENT` with the fields. Stored per field
  and outside property with who and when (`plugin_policy_acks`, history `acknowledge`); a field
  moved to another property needs a new one. A plugin whose automatic field lacks one does not
  run (`auto-not-acknowledged`; e.g. the package's recommended defaults right after install).
  **A create that would run automatically** (milestone 4: `log_meeting: auto`) needs the same,
  named by the operation (`acknowledgeAuto: [log_meeting]`), stored with the "property"
  `create:<object>` (`AUTO_CREATE_PREFIX`): the admin confirms no HubSpot workflow starts when such
  an object is created.
  Reading HubSpot's workflows to check this automatically would need more key scopes — an option
  for later, not taken now.
- **An operation reaching people outside the company is never `auto`**: refused in the
  declaration (an external create with `policy: auto`, auto defaults while an external update
  exists), refused in a mapping (`policy: auto` on a field an external update writes), and
  clamped to `prior` at run time whatever is stored.

## The mapping (読み替え表)

- Per company and business plugin (versioned on the server, P4); the recommended one ships in the
  business package. Read against its use of the installed connector (saving needs that connector
  installed at a version it accepts, else 409 `CONNECTOR_REQUIRED` naming it). Top level: one key per
  object with a record type, plus `people` and `policy`.
- Per object: `visible_to_folder` (a company path; not a private folder — checked by the server in
  P4; `null` = the whole company. A mapping **saved** from now on must write it for every object — a folder
  or `null` on purpose — else 400 `MAPPING_INVALID`; one in force, restored or recommended without it still
  reads as the whole company: `records.md` "全社 is a choice"), `import { pipelines, updated_within_days (1–3650), max (≤ 10,000, default 500) }`,
  `fields: { <ACB field>: { from, write, values?, people? } }`, `links: { <link of the type>:
  { from_association } }` (the design's `customer: { from_association }` sits under `links`).
- Fields name the type's server fields (or `title` / `summary`, never written back). A choice
  field needs `values` (outside value → ACB option); a person field needs `people` (a table of
  outside id → member id; ids only, never names, 13.10). `write: true` needs an update operation
  for the object, and the translation must be reversible: values and people tables one-to-one,
  no two fields writing the same outside property.
- `checkMappingAgainstProperties` (「HubSpot に聞いて確かめる」, P8): unknown properties / values
  and writing a read-only property are errors; writing an `auto_properties` entry (a property the
  outside system sets itself, e.g. HubSpot's `hs_deal_stage_probability`) is a warning.
- Translation (`externalToAcb`, `acbToExternal`): the AI's tool arguments are ACB words; the
  mapping turns them into each company's outside values (one plugin, different mappings).
  Writing refuses as a whole when any field is not written back or a value has no translation;
  reading leaves untranslatable values out and reports the field name only, never the value.

## The shelf (P4, `adapters/plugin-shelf.ts`, `services/plugin-shelf.ts`)

- `PLUGINS_DIR` (`lib/config.ts`; outside `DATA_DIR`; unset = empty shelf), put there by the
  operator (div) with `cli/collect-plugins.ts` ("Where packages come from"): one folder per package named `<id>@<version>` of its declaration, holding
  exactly `plugin.yaml`, optional `mapping.yaml`, `types/<name>.md` (contract 2 also `steps/`,
  `ui/`, `signature.yaml`; `scripts/` refused by name). Read at startup
  (`index.ts` logs what was loaded and, per refused folder, its name and the rule's sentence —
  never a file's content). **Not used**: any other file or folder (a program has no place), a
  symbolic link, a file over 256 KB, a folder name that does not match, anything
  `validatePluginPackage` refuses. Never read from a company repository; never synced.
- **Fingerprint**: v1 (contract 1) sha256 over every file's path and content; v2 (contract 2,
  "Contract 2") over each file's hash in name order. The company's install records the
  fingerprint of the version an owner/admin chose; a package changed under the same version is
  not used for that company (`package-changed`) until they choose it again. The hash fixes the
  content; it does not prove who made it — where packages come from is guaranteed by who may
  write `PLUGINS_DIR` (the operator; read-only deployment; never replace a published version).
- **`available_to`** (§8-4): a package listed for other companies does not exist for this one —
  not in `GET /plugins`, and `GET|PUT /plugins/:id…` answer the same 404 `PLUGIN_NOT_FOUND` as an
  id that exists nowhere (permission matrix `CROSS` rows with a package only the other company
  may use).
- **Server-wide stop** (the operator, kill switch 1): `<PLUGINS_DIR>/stopped`, one `id` or
  `id@version` per line (`#` comments, `*` = every package), read on every plugin call; a file
  that exists but cannot be read stops everything (fails closed). Stopping a connector stops
  every business plugin's use of it (`connector-stopped`); stopping a business plugin stops its
  own use (`stopped`).
- Connectors and business plugins are read **on their own** (`services/plugin-shelf.ts`): a business
  plugin whose connector is not on the shelf is still used (inside ACB); its combination is
  checked when it runs. Old connector shapes are refused with the reason ("Two roles").

## Where packages come from (owner, 2026-11-02)

The real packages are not in this public repository. Each lives in a **private repository per
visibility boundary** (who may read it), one folder per version `<id>@<version>/` (exactly what the
shelf holds) and a tag `<id>@<version>` per published version: one **connectors repository**
(`hubspot@*`, shared by every business plugin) and **one repository per business plugin**
(「法人営業」 `corporate-sales@*`, 「番組企画」 `program-planning@*`; a new business plugin gets its own,
the owner approves merges there). The first, shared repository is archived. A published version's
folder never changes; a fix is a new version. **Never name these private repositories (or any other
private location) in this public repository** — code, tests, rules or comments (owner, 2026-11-03);
examples use `example-org/…`.

The operator fills `PLUGINS_DIR` with `server/src/cli/collect-plugins.ts`
(`adapters/plugin-collect.ts`), run where `git` and `gh` can read those repositories (not in the api
container), then restarts the api:

```bash
cd server && node --import tsx src/cli/collect-plugins.ts --lock <plugins.lock> --dir <PLUGINS_DIR> [--prune]
cd server && node --import tsx src/cli/collect-plugins.ts --fingerprint <package folder>   # for a new lock line
```

- `plugins.lock` (the operator's file, not in this repository): `<repo> <id>@<version> <fingerprint v2>`
  per line, `#` comments; `<repo>` is `owner/name` on GitHub (cloned with `gh auth git-credential`)
  or a git URL / path.
- All or nothing: every package is fetched at its tag and its fingerprint v2 (the shelf's,
  `pluginFingerprintV2` over every file) compared with the lock before anything is written; a
  mismatch, a missing folder or a version already on the shelf with other content refuses the
  whole run. Written through a dot folder in the shelf (skipped by the shelf) and renamed into place.
- Other folders stay; `--prune` removes only `<id>@<version>` folders the lock does not list (never
  `stopped` or anything else). Output is names and fingerprints only.
- Test: `server/tests/unit/plugin-collect.test.ts` (tag content byte for byte and the shelf's own
  fingerprint, refusal on a differing fingerprint with nothing written, no replacing a version,
  prune only unlisted packages, strict lock).
- **Signing** (`plugin-trust.md`; P2, nothing enforced yet): the owner signs each company's list
  from the same lock — `cd server && node --import tsx src/cli/plugin-trust.ts sign-targets --trust
  <trust repo main> --company <id> --server <PUBLIC_URL> --lock <plugins.lock> --packages <id@ver,…>
  --key <targets key .pub> --key-id <id>` (Secretive signs, Touch ID). Each package's tag commit
  must be reachable from its repository's `main` (the reviewed merge) and its folder's fingerprint
  v2 at the tag must equal the lock's; a package for every company goes into every company's list.
  The daily freshness documents and the server's copy: `plugin-trust.md` "P2", `deployment.md`
  "Plugin trust documents".

## A company's install, mapping and history (P4, `services/plugins.ts`)

Code: `services/plugins.ts` (install, on / off, read scope, mappings; composes the rest),
`plugin-evaluation.ts` (`active()`'s checks, an install's `problem`), `plugin-views.ts` (the
admin page's answers), `plugin-relay-scope.ts` (`relayPolicy`, the read scope), `plugin-ai-tools.ts`
(P7), `plugin-service-common.ts` (words, `ActivePlugin`, `storeBusinessTypes`).

Owner/admin only (others 403, non-members 404); routes (`routes/plugins.ts`, contract
`shared/types/plugins.ts`) under `/api/companies/:companyId`:

```
GET  /plugins                            the shelf as this company sees it + its installs (problem per install)
GET  /plugins/:pluginId                  install, mapping in force, versions, effective field policies, mapping errors, history (50)
PUT  /plugins/:pluginId                  { version, keyId } install or change (a connector: its key; a business plugin: keyId null,
                                         its first version with a mapping.yaml = mapping version 1)
PUT  /plugins/:pluginId/enabled          { enabled } on / off (a connector needs a read scope; a business plugin stores its types)
PUT  /plugins/:pluginId/read-scope       { departmentIds, userIds } a connector: who may read it through the relay (below)
PUT  /plugins/:pluginId/mapping          { text } a business plugin: a new mapping version (YAML; field policies are its `policy`)
POST /plugins/:pluginId/mapping/restore  { version } an earlier version saved again as the next one
POST /plugins/:pluginId/mapping/check    { text? } 「HubSpot に聞いて確かめる」 (P8, below)
```

- **Starting values** (管理画面の見直し 2-4, owner decision 2026-11-02; set once, never over what a
  company chose): a business plugin's **first install turns it on** at once when it can run (as
  `PUT …/enabled` would, history `enable` with `from: install`; one that cannot stays off), and
  turns the records feature on. The departments it is used in = the departments whose folders hold
  its mapping's `visible_to_folder`s (the recommended mapping at install, or the first saved
  mapping). With them, on a business plugin's first install / first mapping and on a connector's
  first install: the connector's relay **read scope, while empty**, becomes those departments
  (history `read-scope`, `from: starting-values`), and each role the business plugin declares,
  **while never assigned**, goes to those departments' 部署の管理役 (`plugin-roles.md`). Tests:
  `tests/integration/plugins.test.ts` 「starting values」, `plugin-roles.test.ts`.
- Tables (company handle `plugins`, `adapters/sqlite/plugins.ts`): `plugin_installs` (version,
  fingerprint, enabled, `key_id`, mapping version in force), `plugin_mappings` (every version's
  YAML), `plugin_history` (install / change / enable / disable / mapping / restore; JSON without
  any secret). Triggers (`db/schema/plugins.ts` `migratePluginTables`): `key_id` must be a **company key
  of the same company** (another company's key or a member's own key throws), a mapping only
  under its own company's install, no row moves to another company
  (`tests/unit/company-data.test.ts`).
- The key (a connector's): a company key (`scope: company`) of the declaration's `service`, chosen
  by id; its value is never read here. Another company's key, a member's own key, a key of another
  service or any key for a business plugin → 400 `KEY_NOT_USABLE`.
- Server checks of a mapping (on save and on every `active()`): `people` name members of this
  company; `visible_to_folder` is not a private folder nor inside one. → 400 `MAPPING_INVALID`
  with `errors` (Japanese sentences).
- **Turning a connector on** needs its package usable and its key (else 409 `PLUGIN_NOT_READY` +
  `problem`) — no business plugin, no mapping;
  it also turns the relay's **read-only switch on** for the plugin's service (owner 0.21: writes
  go only through the plugin's typed operations; recorded in the key broker's history as the
  admin's change; turning the plugin off leaves the switch as it is). It also needs a **read
  scope** (below; else 409 `READ_SCOPE_REQUIRED`, so a forgotten setting never opens the relay to
  everyone). A change of version or key
  on a plugin that is on must keep it running (409 `PLUGIN_WOULD_STOP`, nothing changed), and a
  connector's change must not stop a turned-on business plugin's use of it (409
  `PLUGIN_WOULD_STOP`, `problem: connector-mismatch`, `dependents`; turn that business plugin off
  first). **Turning a business plugin on** needs only its package (operator stop, shelf,
  fingerprint) and stores its types; turning it off always works. Its other answers: `NOT_A_CONNECTOR`
  for a key, read scope or `connection/renew`; a connector answers `NOT_A_BUSINESS` to a mapping
  and `not-a-business` to import / operations; a business plugin without `connector`
  `NO_CONNECTOR` / `no-connector`.
- **A change writes only its own fields, on what it checked** (SERVERCORE-4, 2026-11-23): installing /
  changing a version or key and turning on await (the operator's stop file, the connector's evaluation)
  between reading the install and writing it. There is no whole-row save: `addInstall` (a first install;
  someone first → refused), `changeInstall` (version, fingerprint, key, on, a managed connection's start —
  never the account, connection or mapping version) as a compare-and-set on what the checks read
  (version, fingerprint, key, on / off, connection), and `turnOff`, **unconditional** (a stop always wins).
  The write runs in one `transactions.run` that also re-reads what it adds (the recommended mapping only
  while the mapping version is still 0) and, for a connector's change, compares the turned-on business
  plugins using it with those the dependents' check judged, and a business plugin's types with the other installs' owners (`TYPE_OWNED_ELSEWHERE`). Changed meanwhile → 409 `PLUGIN_CHANGED`
  (nothing written; the admin shows 「ほかの人がこの設定を変えたため…」); the same change made by someone
  else first → ok, written once. A first install's automatic turning on happens only while the install is
  still the one just made (else it stays as the other owner / admin left it). An account bound or a
  mapping saved meanwhile is kept. Test: `tests/integration/plugin-install-race.test.ts` (holds the shelf's
  stop-file read with `tests/helpers/hold.ts`; each guard mutation-checked).
- **`active(companyId, businessPluginId)`** — the business plugin's use of its connector
  (`ActivePlugin`: the combined manifest, its types and mapping, the connector's key, connection
  and account, `fingerprint` = `<business>+<connector>`), for the connector (P5) and the typed
  operations (P6), re-decided on every call, so each kill switch acts from the next call: the
  business plugin's operator stop → `stopped`; its switch → `off`; its version not on the shelf for
  this company → `not-on-shelf`; changed package → `package-changed`; its connector not installed /
  not on the shelf → `connector-missing`; the connector's operator stop, switch or changed package →
  `connector-stopped` (collecting facts — reconcile — ignores both plugins' stops and switches);
  the connector too old or lacking what is used → `connector-mismatch`; key deleted / not a company
  key of the service → `no-key`; key stopped (「鍵を止める」, 「すべての鍵を止める」) →
  `key-stopped`; the key's hosts do not include the declaration's host → `key-destination`; mapping
  missing or no longer passing → `mapping-invalid`; an automatic field not acknowledged →
  `auto-not-acknowledged`. A connector's id → `not-a-business`; a business plugin without
  `connector` → `no-connector`. An install's `problem` in the answers is the same evaluation (for a
  business plugin: about its connector-backed parts — it may be on and in use meanwhile).

## The relay and a managed connection (review §5.1 / §5.2, P4)

A connector turned on at least once makes its service a **managed connection** for the company
(`plugin_installs.managed_since`, never cleared). From then on, on **every** relay call
(`services/broker-relay.ts` step 2a, `plugins.relayPolicy`), whatever the token's age or the
plugin's switch:

- **No writes**: only GET / HEAD and POSTs to the **declared search paths** of the installed
  version (exact path, not `*/search`); a method-override header is refused → 403
  `ACB_MANAGED_BY_PLUGIN`. Turning the plugin off does not bring writes back; the key broker's
  read-only switch cannot be turned off (409 `MANAGED_BY_PLUGIN`). Writes go only through the
  plugin's typed operations (P6), which never pass the relay.
- **Reads only for the connection's read scope** (owner decision 2026-10-31, design §9
  「中継で HubSpot を読める人」; replaces P4's "only those who may see every card"): an owner /
  admin chooses, per connection, departments and / or members (`PUT /plugins/:id/read-scope
  { departmentIds, userIds }`, the admin page's 「<HubSpot> を読める人」). A member named, or who
  can read the folder of a named department (`recordReader` on the department's folder, so owners
  / admins count for a department but not by role alone), and their AI (any broker token of
  theirs) read everything the relay already allows (deals, companies, owners, contacts,
  meetings…); everyone else and their AI → 403 `ACB_READ_NOT_ALLOWED`. **No filtering by deal
  inside the scope** (owner: 「案件ごとに分けなくて良い」). **Empty = nobody**: turning on needs a
  scope, and it cannot be emptied while on (409 `READ_SCOPE_REQUIRED`; turn off first). Only this
  company's departments and members (400 `READ_SCOPE_INVALID`; table `plugin_read_scopes` behind
  the company handle, triggers: subjects of the same company, no row moves). A new connection
  (`connection/renew`) carries the scope over. History `read-scope` (ids only). Every managed relay
  call is logged in the AI action log with the member, `connection` and the path as a pattern
  (`relayPathPattern`: outside ids → `{id}`) — never a body or the key. Tests:
  `tests/integration/plugins.test.ts` 「who may read HubSpot through the relay」 (each guard
  mutation-checked), permission matrix row + `CROSS`, `company-scoped-sql.test.ts`.
- Companies whose plugin was never on keep the relay as before when they already had the key
  (audit B-M6: a key registered later reads only until an admin allows writes, `key-broker.md`
  "Read-only by default"). **Inventory (2026-10-31)**:
  div's `法人ソリューション/.claude/skills/anken-sync` reads (owners, pipelines, deal search /
  get, v3 paths) **and writes** (creates deals, PATCHes deals, creates meetings) through the
  relay when the app gives it `ACB_HUBSPOT_*`; `weekly-report` prepares the same variables. The app gives
  them only in a consultation a person is in — never in a scheduled job's or another unattended turn
  (`key-broker.md` "Unattended turns get no pass").
  Turning the HubSpot plugin on for div stops anken-sync's writes (and its v3 searches) there
  until it moves to the typed operations — an owner decision.

## Connections (review §5.7, §5.8)

- A connector's install is one **connection**: `connection_id` (new at install) and `account_id`
  (the outside account), shared by every business plugin using it (`bindAccount` /
  `connection/renew` act on the connector; the pace below is per connection). A package that writes must declare `account_info` (a GET; the connector reads
  HubSpot's `portalId` from it). The first answer binds the connection (`bindAccount`, a
  compare-and-set; history `account`); on every import and refresh (and before every P6 write)
  the account is read again, and another account → `ACCOUNT_CHANGED`: nothing is read into or
  written for the old connection until an owner/admin starts a new one (`POST
  /plugins/:id/connection/renew`, history `connection`; account bound again by the next call).
  Rotating the key keeps the connection. Outside ids are keyed by company + connection + account
  + object + external id (`plugin_external_links`), so the fake and the real HubSpot, or two
  accounts, never mix (their records are separate). Undo never writes to another account (P6).
- **Records of an earlier connection** (owner, 2026-11-01, after staging showed one deal three
  times): kept as they are — never deleted, ledger untouched — but marked in every answer
  (`fromOldConnection: true`, `notice` = `OLD_CONNECTION_LABEL`
  「前のつなぎ先から取り込んだもの（いまは使われていません）」), left out of `POST /records/query`
  unless `includeOldConnection: true`, never in 「あなたの番」, and nothing runs on them: every
  operation, `refresh_deal` included, is 409 `NOT_LINKED` with nothing asked outside. Old = no
  link of the record is on a current connection of the company's installs (`oldConnectionRecordIds`). The AI's
  tools say so (`records_query` / `records_get` descriptions, `RECORDS_INSTRUCTIONS`). Test:
  `tests/integration/plugin-import.test.ts` 「records of the earlier connection…」 (each filter
  and the company condition mutation-checked).
- **A real secret never reaches the fake**: while a service goes to its practice copy
  (`ACB_FAKE_HUBSPOT_URL`, staging; per service — `ACB_FAKE_GOOGLE_URL` alone leaves HubSpot
  real, `google-connector.md`), registering a company key, replacing one or saving an own
  key whose value is not a practice key (`pat-fake-…`, `PRACTICE_KEY_PREFIX`) is refused (400
  `REAL_KEY_ON_PRACTICE`), and the practice way out (`adapters/upstream-practice.ts`) never sends
  a request whose credential is not a practice key (`practice-real-secret`; a key saved before
  the redirect was on). Test: `tests/integration/broker-practice-upstream.test.ts`.

## The connector (P5, `services/plugin-connector.ts`)

- The only part of the core that talks to an outside system for a plugin. It makes exactly the
  declared calls — the endpoint's fixed method and path template under the one `base_url`, `{id}`
  filled with a plain outside id (`EXTERNAL_ID_RE`), a query of fixed parameter names — to the
  declared host only, through the key broker's way out (`UpstreamClient`: address checks;
  staging's practice redirect). Anything else is `not-sent` / `undeclared-call`.
- The key: `vault.reveal` right before each attempt, only into the service's credential header
  (`Authorization: Bearer` for HubSpot); never logged, stored, returned or put in an error. Error
  answers' bodies are dropped (they could echo what was sent).
- Wire format: the services build every request body and query and read every answer only
  through the port `ports/connector-wire.ts` (`ConnectorWire`: `searchBody` / `searchPage`,
  `getQuery`, `objectOf`, `idOf`, `updateBody`, `createBody`, `accountOf`, `propertyList`,
  `contactOf`, and the property names `lastModified`, `pipeline`, `idOnly`, `contacts`). The one
  implementation is HubSpot's CRM API, `adapters/crm-hubspot.ts` (search `{ filterGroups,
  properties, sorts, limit, after }` → `{ results, paging.next.after, total }`; objects `{ id,
  properties, associations }`; account `{ portalId }`; `pipeline` and `hs_lastmodifieddate` for the
  import window), handed in by the composition root. Another shape is another adapter behind the
  same port (chosen per declaration there) — never conditions in a declaration (§8-1), never a
  service name in a service. Test: `tests/unit/crm-hubspot.test.ts` pins each shape as the
  services built it before (the fake HubSpot ignores operators and sort direction, so it cannot).
- **Pace**: per company × connection at most 80 requests per 10 s and 4 searches per second
  (HubSpot Free / Starter: 100 per 10 s, search 5 per second; headroom for scripts on the same
  key), waiting rather than failing.
- **Retries differ by kind** (review §5.6). Reads (get, search, lists, account): after a 429, a
  5xx or a failed connection — wait `Retry-After` (capped at 10 s) or 1 s, 2 s, 4 s; at most 3
  retries and 15 s of waiting (HubSpot does not say how long to wait after a 429; this is our
  conservative choice). **Writes (update, create, archive) are never re-sent**: a 429 / 5xx is
  returned as is; a connection lost after sending (anything but dns / tls / a refused address) is
  `unknown` — the caller compares the outside state with its stored evidence (P6) and **never
  re-sends a create**.
- **`precheck` before every attempt**, also after each wait: the plugin's `active()` (every kill
  switch), the same connection, the records switch, and the caller's membership / role (review
  §6.5). A refusal sends nothing.

- **A deal's contacts for outbound mail** (milestone 4 G8, `outbound-mail.md`):
  `pluginImport.recordContacts(member, recordId)` reads, fresh, the record's `get` with its
  contacts' association and each contact's `get` (the wire's `contacts`: HubSpot's `contacts`,
  `email`, `firstname`, `lastname`) through the declared object `contact` (`CONTACT_OBJECT`, a
  `get` only, no record type: people are never imported). Only for a deal the member may read,
  imported through the current connection, by a member in the connection's read scope
  (`plugins.readAllowed`); the account is checked first; nothing is stored. A package without a
  `contact` object offers no contacts. **Declaring it is the capability** "can provide contacts":
  `plugins.contactProviders(companyId)` lists the display names of the installed connectors that
  have it, and outbound mail asks that, never a connector by name.

## The outside system's name (owner decision D13, 2026-11-30)

The core (`server/src/services`, `routes`, `ports`, `shared/core`, the app) **names no connected
service** — not in a condition, not in a sentence for members, not in a comment. How a service
speaks goes in its declaration, or, when a declaration cannot say it, in one adapter behind a port
(`ports/connector-wire.ts` ← `adapters/crm-hubspot.ts`); a feature asks a capability ("a connector
that can provide contacts"); a member reads the service's **display name**.

- **The display name** (`services/outside-words.ts` `outsideName`; the sentences themselves are `shared/core/outside-words.ts`, one copy for the server and the app, re-exported there): the key broker's label of a
  built-in service (`builtinBrokerService(service).label`: 「HubSpot」), else the connector
  declaration's `label`. `plugins.outsideLabel(companyId, pluginId)` finds it for a connector or a
  business plugin's connector — from the installed versions on the shelf, else the newest the company
  may use — also while the plugin cannot run (for the sentence saying so); a business plugin whose
  connector is not on the shelf → the built-in service of the connector's id; unknown → 「つなぎ先」.
- **Every sentence naming it** is in `outsideWords(name)` (`plugins.outsideWordsFor(companyId,
  pluginId)`): the undo notices, 「もう一度作る」's warning, not running, the account checks, reads
  and writes that failed, a stale approval, the auto acknowledgement — and `notAConnectorText`.
  For 「HubSpot」 each reads word for word as the hard-coded text it replaced (test
  `tests/unit/outside-words.test.ts`); a contract-3 connector's 「いまは … とつながっていません」 now
  names its own service (it said HubSpot before). The app's chat card says the server's undo
  notice (`undoNoticeText` / `createUndoNoticeText`) from its own `systemLabel` (`client/shared/plugin-operations.ts` `appliedNotice`, 「つなぎ先」 when it has none).
- **A restore's sentences** (owner decision after D13, 2026-12-01; deployment.md "After a restore"): the bell's
  `company_restored` and the emergency stop's reason name the company's installed connectors by display name
  (`companyRestoredText` / `restoreStopReason`, `plugins.connectorNames`, bound as `connectorNamesOf` in
  composition.ts), 「つなぎ先」 when there are none; with the built-in HubSpot connector word for word as before
  (`tests/integration/restore-notice-names.test.ts`, mutation-checked: each binding).
- **「会議のあと」 (4b-4, removable)** keeps the stored write target `hubspot` (its files on members' PCs) and its one
  display name in one place each (`SET_WATCH_OUTSIDE_TARGET`, `SET_WATCH_OUTSIDE_LABEL`, `client/shared/ai-turn-steps/set-watch.ts`):
  the screen is not told the connector's label yet.
- **The guard**: `server/tests/unit/no-service-names.test.ts` (services, routes, ports, lib,
  `shared/core`, `shared/types`) and `client/tests/no-service-names.test.ts` (the app, tests not scanned) fail on any
  mention of a name in `SERVICE_NAMES` (`shared/testing/service-names.ts`: `hubspot`, `lstep`,
  `newtm`, `salesforce`, `kintone`; any case, snake / kebab / camelCase, not inside another word).
  Allowed, each with its reason: the key broker's built-in list (`shared/core/key-broker.ts`), a
  site's folders (`client/connectors/`, `connector-maps/`, `browser-lines/`), the app's composition
  root (`electron/main.ts`), the plugin trust fixtures script. Mentions from before the rule are a
  per-file count (`KNOWN`) that **only shrinks** (a lower count fails until the number is lowered).
  A new connector's name goes into `SERVICE_NAMES` when it is planned. Not caught: a plural
  (`hubspots`), a katakana spelling, a mention swapped for another within a file's known count. A PR touching a connector
  states 「本体に増えたサービス名：0件」 with `git grep -i <name> server/src shared/core client`.

## Import (P5, `services/plugin-import.ts`)

- `POST /plugins/:pluginId/import` (owner/admin, a business plugin; 404 for a plugin the company
  has not installed): one run per company at a time (409 `IMPORT_RUNNING`), at most 5 minutes, one
  company per run (no server-wide sweep). Needs the plugin running (409 `PLUGIN_NOT_ACTIVE` +
  `problem`) and the records switch on (409 `RECORDS_DISABLED`). The account is checked first.
- Per mapped object with a `search`: the mapping's window (`pipelines`, `updated_within_days`,
  newest first) up to `max`; per item, when the mapping has `links`, a `get` with the
  associations and the linked objects' own `get` (a target object needs a record type, a `get` and
  a mapping section; at most 20 per link). Values through `externalToAcb` (untranslatable values
  reported by field name only).
- Records are written by the engine's **external entry** (`createExternalRecordWriter`,
  `records.md` "Outside systems"): **server-only, no file, no commit** (owner rule §8-3), folder =
  the mapping's `visible_to_folder`, ledger actor `external` / the business plugin's id with a
  **receipt** (`kind: observed`: who changed it outside is not known). A type that follows a parent
  (`place_follows`): a parent the record would be wider than is left unlinked and reported as a problem
  (「…つなぎませんでした」), never widened (`records.md` "Following the parent's 見える範囲"). An outside object another
  business plugin already brought in is skipped (「ほかの業務の記録」). The business plugin's types
  are stored when it is turned on, and again here if a newer version came meanwhile.
- The report says what happened, not more (review §6.8): per object `seen / created / updated /
  unchanged / truncated` (the `max` cut it) and problem counts; status `complete`, `truncated`,
  `stopped` (a kill switch between requests), `failed`, `timed-out` — kept in the history
  (`import`). "Not in the map" never means "not in HubSpot".
- `refreshRecord(member, pluginId, recordId)` (for P6's reads and writes): only a record the
  member may read (else the same 404 as a missing one, and **nothing is asked outside**; review
  §5.1 — there is no read by outside id); only one imported through the current connection and
  account. **Read again around every await** (second authorization review #3, 2026-12-13): before each request
  leaves (its precheck, also before a retry) and after each answer, the member's role and the record are read again
  (`readsRecordNow`, `services/record-access.ts`: `recordReader` decides); taken away → nothing more is asked and the
  answer is the ordinary 404 `RECORD_NOT_FOUND`. Every typed operation's answer is built the same way
  (`plugin-operation-records.ts` `answerFor`): a write already sent stays recorded, but someone who lost the record
  meanwhile gets the missing-record answer, not the operation (the write stays known to a run's key and the
  approval through `Refusal.effect`, never in the body; `records.md` "Execution runs"). A refusal built from the outside
  system after its awaits (a conflict naming the outside values, an account change) goes through `refusalNow` the same
  way — direct runs, undo, an approval request's payload — and so does reconcile's answer. Similar records
  (`plugin-operation-similar.ts`) and a deal's contacts (`recordContacts`) are read again before they are answered.
  The connector reads the key **before** the caller's precheck, so nothing outside is awaited between the last
  check and the send (`plugin-connector.ts`). Approving is answered to the approver, who saw the request: a create
  sent on approval is not checked against the requester (`sendNewRecord`), so the approval always learns what was sent.
  `readsRecordNow` also answers no while the company's records are off. A contacts read asks the connector's read
  scope as well as the record before each request and before answering. An update that changes nothing outside is
  answered by the same rule; reconciling a create on no record asks the actor-or-owner/admin rule again with the role
  now; 「もう一度作る」 records its replacement also when the answer was withheld (`effect`), so the original is never
  recreated twice; the AI route of an operation reads its token again before answering. **Every** request — the
  typed `call` as well as a declared one — asks the caller's synchronous check once more inside the way out, after the
  host lookup (`beforeRequest`): a precheck is a `Precheck` built with `withNow(awaited, now)` (`plugin-connector.ts`;
  `precheckFor` in `plugin-operation-checks.ts` and `plugin-import.ts`: the plugin read by the awaited part, the role,
  records on, who may and the record by `now`), and the connector asks `lastCheck`, else `now`. An approval's answer
  carries the operation only while the **approver** reads its record after the send, and the card after it is
  built for the approver's role read again (`approvals.ts` `approve`; the approval is settled either way). `now`
  also reads the installs again (the business plugin and its connector on, same versions, same mapping version), so
  a policy changed during the host lookup stops the write (compared with the plugin the request was prepared from:
  versions, mapping version, key); the mapping check's typed calls use `withNow` too and its report is answered only
  to a still owner/admin; contract-3 calls (`plugin-calls.ts`) build their precheck with `withNow` (inventory test). Tests: `tests/unit/plugin-connector.test.ts` 「a typed write: access taken away while
  the host is looked up…」, `tests/integration/approvals.test.ts` 「the approver loses the record while it is sent」,
  **Round 3** (authorization review follow-up): the installs are compared by one helper, `installsAsPrepared`
  (`plugin-connector.ts`: both installs on, same versions, mapping version, key **and connection**), asked by every
  precheck's `now` (operation checks, import, the mapping check with `whileOff`) and by `recordContacts`' `still` — a
  connection renewed or a key replaced during the host lookup, or the plugin turned off while contacts were read for a
  mail, sends or offers nothing. `now` also asks the AI's token (`actorGone`). An import writes an object only after
  `stillWrites(precheck)` (the page and each object's get were awaited). An approved operation asks the **approver**
  again inside every precheck (`executeApproved` → `asApproved`: `approverNow` from `approvals.ts`, the role, the
  approval still pending and theirs to approve, the record) and after each of its own awaits (403 `NOT_APPROVER`).
  The package route asks `listedNow` and the membership again after the files are read (else the same 404). Tests:
  `plugin-operations.test.ts` 「…token revoked while the outside system is read…」, 「the connection renewed…」,
  「a deal's contacts handed to a caller that awaits…」, `plugin-import.test.ts` 「the plugin turned off while an object
  of a page is read…」, `approvals.test.ts` 「the approver removed while the outside record is read…」,
  `plugin-distribution.test.ts` 「turned off, or the member removed, while the files are read…」 (all mutation-checked).
  `tests/unit/answer-after-await-inventory.test.ts` (every `precheckFor` uses `withNow`).
  Tests: `tests/integration/plugin-operations.test.ts` 「access taken away while the outside system answers…」, 「…never a
  third create」, 「reconciling a create on no record…」,
  `tests/unit/plugin-connector.test.ts` 「the caller's check is the last await…」 (mutation-checked).

## Who sees its records (「見られる人」, owner decision 2026-12-11; `services/plugin-audience.ts`)

Owners / admins choose per **business plugin** who sees its records: the whole company, or departments, groups and people
mixed (at least one). **Until someone chooses** (no `plugin_audiences` row) nothing carries an audience: the folder alone decides.

- **One record audience per plugin, for good** (`plugin_audiences.audience_id` → `record_audiences`; `records.md` "Audiences"):
  choosing again replaces only who it names, so every record follows at once. The relay's read scope is another setting, untouched.
- **Saving is one transaction, all or nothing**: the audience, `permission_history` (`plugin-audience`), the plugin's history
  (`audience`), and the audience given to every record of the plugin — its links of **every** connection, **and every record of its types
  made in ACB** (by a person, the AI, a file; not one another plugin brought in, not an owner-only one) — plus what was made from them
  (`recordsMadeFrom`) and the approvals of records not made yet (their `operation` is the plugin's). Every save, not only the first.
  Not a 会議 or 来た連絡 that merely links one. A record another audience decides → 409 `PLUGIN_AUDIENCE_CONFLICT`, nothing changes;
  someone saved meanwhile (`revision`) → 409 `PLUGIN_AUDIENCE_CHANGED`.
- **What is written later** takes it at the write: `pluginAudience` asked in the writer's own transaction (`plugin-import` `applyOne`,
  `settleCreated`; the approval request of a new record), so a choice made while an outside answer is awaited is never missed.
- **Made in ACB, not brought in**: the engine's `typeAudience` port (`RecordEngineDeps`, the indexer's too), filled in by composition with
  `pluginAudiences.typeAudience`: the engine asks by **type** and is told an audience, never a plugin. Asked by the generic create
  (person and AI), `share` and the record-file index; whoever is outside is refused (403 `OUTSIDE_AUDIENCE`, 「…を見られる人に入って
  いないため、作れません」). Reading never looks at the type: `audience_id` alone. Others need nothing: the service writer makes no plugin
  type, undo makes no record, a step's or a job's run creates through the generic create, a file that comes back is indexed again.
  Whose a type is: the installed business plugin declaring it, **on, off or stopped** (one type has one owner: `typeOwnerConflict`); its
  package off the shelf, the one that had it at the last save (`plugin_audiences.record_types`). Another plugin owning it now decides.
  A record **file** of such a type is in it on the map only: the file is still its folder's readers' (no plugin type today is a file's).
- **Making a record needs its folder and the audience** (`newRecordReadable`: the request, and again when approved).
  Asked again right before each send (`precheckFor`, `makesRecord`): whoever was taken out meanwhile sends nothing.
- Counts are of records the asker may read (not someone's owner-only 決めたこと, for an admin either).
- What was made from its records keeps its place: the audience narrows it, no wider than it already was, and its sources' folder
  is not added afterwards (a new one is refused such a place: `combinedRules`).
- It holds while the plugin is off or stopped, and can be changed then.
- Routes (owner / admin; 403, unknown 404, a connector 409 `NOT_A_BUSINESS`): `GET` / `PUT …/plugins/:id/audience`,
  `POST …/audience/preview` (who would newly see how many; changes nothing; the count and the preview ask the one rule of who reads a record, records.md, so an approval request or a 「やりとり」 is counted for its people only and never "gained" by an audience). `cannotReadFolder`: whom it names who still see
  nothing of a folder the records are in (the mapping's, and those of records already there); empty for the whole company.
- **The admin's 「見られる人」 tab** (`admin/src/components/business/business-audience.tsx`; the list is `ReaderPicker`, shared with a
  department's 見られる人): says 「いまは全社に見えています」 until chosen; a save asks `preview` first and, when anyone gains, confirms with
  the counts; `cannotReadFolder` by name; on `PLUGIN_AUDIENCE_CHANGED` the choice in force is shown instead. **A first
  「使い始める」 needs the choice** (nothing preselected); the server takes it only once installed, so it is sent right after, and a
  failure there is said while 動くまでの準備 keeps asking. A chosen department or group with nobody in it is said. Who it is
  *shown* to (使う人) is another setting.
- Tests: `server/tests/integration/plugin-audience.test.ts`, `admin/tests/business-audience.test.tsx` (mutation-checked).

## Who uses it (「使う人」, owner decision 2026-12-11; `services/plugin-users.ts`)

Whose screens a business plugin's things are put on unasked. **How things look, never a permission**: never read it to allow or refuse.
The order: is it on for the company → **is it this member's work (this)** → does the member show it (their own switch). Not mixed.

- **One answer, `createPluginUse().uses`**: not among who sees its records → no; holding one of its roles (or a まとまり's) → yes; else those
  chosen, or — nobody chose, the ordinary case, nothing stored — whom 「見られる人」 **names** (an owner or admin only when named). Neither
  chosen: everyone, as before.
- `plugin_users.subjects` NULL = as 「見られる人」 again (the row stays for its `revision`).
- What asks it: the meeting's suggested まとまり and 「どの〇〇の会議ですか？」 (`minutes.ts` `suggestedKinds`); the AI's writing operations
  (`plugin-ai-tools.ts`: left out of a consultation's tools, not of a run's; the gate does not ask it). The app: `GET /me/plugin-use`
  → `notUsed` plugin ids (an older server has none = all used). The choosers show only the member's own 案件 already (`tasks-ui.md`).
- Still reach everyone who may see them: search, `records_query`, what is asked of them (approvals, やること), linking by hand.
- Routes: `GET` / `PUT …/plugins/:id/users` (owner / admin; `{ subjects | null, revision }`, 409 `PLUGIN_USERS_CHANGED`).
- Tests: `plugin-audience.test.ts` "who uses it", `features.test.ts` (meetings).

## Typed operations (P6, `services/plugin-operations.ts`)

Code: `services/plugin-operations.ts` composes the service (run, create, similar records, reconcile,
recreate) from `plugin-operation-checks.ts` (the checks and the precheck before every send),
`-inputs.ts` (bodies), `-records.ts` (the operation record and its view), `-sending.ts` (send,
settle, reconcile — never re-sent), `-undo.ts`, `-approvals.ts` (the approval seam), `-similar.ts` and
`-common.ts` (words, refusals, the one per-object serialiser every part shares). The step gate's
one answer `NOT_IN_STEP` is the leaf `services/not-in-step.ts` (the record engine's create, AI
runs, threads and the AI-token route give it too, without importing the checks).

```
POST /api/companies/:companyId/plugins/:pluginId/records/:recordId/operations/:operation   a person (session)
POST /api/records-ai/plugins/:pluginId/records/:recordId/operations/:operation             their AI (record token)
     update: { expectedVersion, fields: { <ACB field>: value }, note? }   read (refresh_deal): {}
     create on the record (log_meeting): { title, body?, at (ISO with offset), outcome?, note? }
POST /api/companies/:companyId/plugins/:pluginId/create/:operation   a create of a record (create_deal) { title, fields, note? }
POST /api/records-ai/plugins/:pluginId/create/:operation             the same for their AI (act token)
GET  …/plugins/:pluginId/operations/:operationId          (both; only for readers of the record)
POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/undo        people only
POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/reconcile   people only
POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/recreate    people only 「もう一度作る」
```

- Checks, each refusing with nothing sent: records switch on; the record readable by the
  member (else the same 404 as a missing record — the AI only acts on what its owner can see);
  `active()` (operator stop, company switch, package, key, mapping, acknowledged auto fields);
  the AI not stopped (also checked by the service, not only the token); the operation exists
  (a create of a record on the record route → 400 `OPERATION_CREATES_RECORD`);
  the record imported through the current connection; `who` (`viewer` → can read; `ai` only
  where listed and only for what the member may do: the engine's `mayAct`); **the AI's reason
  for a decision operation** (`REASON_REQUIRED`; people may leave it out); every field `auto`
  (a `prior` field — or the stage moved to or from a closing stage — → 409 `APPROVAL_REQUIRED`, an `off` one → 400
  `FIELD_NOT_WRITABLE`; **one such field refuses the whole request**, review §6.3); values
  translatable; `expectedVersion` current. A create: its policy `auto` (`prior` → 409
  `APPROVAL_REQUIRED`, `off` → 400 `OPERATION_OFF`), below. **Over HTTP an `APPROVAL_REQUIRED`
  is never the answer**: the routes call `approvals.runOrRequest` / `createOrRequest`, which make
  the approval request instead → 202 `{ outcome: 'approval-requested', approval, existing }`
  (`approvals.md`); the service's own refusal stays for the approvals service to recognise.
- Then **serialised per outside object** (company × connection × object × id) inside this
  server (review §5.5): the outside account is checked; the object is read again — a difference
  is brought in (an `external` ledger entry) and the request refused as stale (409
  `VERSION_CONFLICT` with the current values); `expectedVersion` checked again. **Limits**: a read
  just before the write detects known differences; HubSpot's object update (2026-03) offers no
  conditional update we can rely on, so a change made in HubSpot between that read and the PATCH
  can still be overwritten. ACB reads the object back after writing and records any other
  difference as an observed change. Two ACB servers would not share the serialisation.
- **The operation record (`plugin_operations`, 操作の控え) is written before the send**: plugin
  version, fingerprint, mapping version, connection, account, outside object and id, the ACB
  fields asked, the raw outside values sent (`written`) and the **raw previous values**
  (`previous`) — those three never change (trigger). States: `pending` → `applied` (2xx: the
  ledger entry is written with the person / AI as actor, `receipt.kind: written`, the note and,
  for a decision, the reason) / `failed` (429, 4xx, nothing sent — known not applied) /
  `sent-unknown` (the answer was lost, or a 5xx) → read back once at once: the intended values
  are there → **`observed`** (recorded as an observed change; **not ACB's confirmed success,
  never undoable** — someone else may have written the same, review §5.6) — else it stays
  `sent-unknown` (`not-observed`). **A write is never re-sent** (the connector never retries
  writes). `POST …/reconcile` (the actor or an owner / admin) reads back again and works while
  the plugin is stopped or off (`active({ collectingFacts: true })`: stops stop new writes, not
  the collection of facts, §6.5).
- **Before every send** (and after any wait in the connector): the plugin still runs on the same
  connection, the records switch, the member's membership and right to act, the AI stop, and
  every field still `auto` under the mapping in force (§6.5).
- **「変更前の値を書き戻す」** (`UNDO_LABEL`; undo, people only — no AI route): only an `applied`
  update not yet undone, by its actor (an AI's change: the member it acted for), **the record's
  assignee for an AI's change nobody approved** (they are told of it, owner decision 2026-11-06) or
  an owner / admin, re-checked like a new write (stops, membership, `who`, policy — writing back
  to or from a closing stage is not automatic: 409 `APPROVAL_REQUIRED`), on the **same connection
  and account** (else `ACCOUNT_CHANGED`), serialised, and only while HubSpot still holds exactly
  what ACB wrote (else 409 `CHANGED_OUTSIDE` with the current values). It sends the stored raw
  previous values to the stored properties — never re-read through the current mapping (§6.1) —
  as a new operation (`operation: undo`, `undoOf`), and marks the original `undoneBy`. Every
  answer carries `undoNotice` (`outsideWords(…).undoNotice`): HubSpot workflows and notifications that followed
  are not undone (§5.4). A value changed B → A → S → A in HubSpot looks unchanged to this check.
- Answers carry the operation record as its record's readers see it (`PluginOperationRecordView`,
  `shared/types/plugins.ts`): the record's title, `actorKind`, and for an applied write
  `changes` — each field before → after, from its ledger entry. The session routes (run, undo)
  take the app's informational provenance `conversationId` / `proposedBy`
  (`selfReportedProvenance`, records.md "Provenance"); it lands on the ledger entry and never
  authorizes anything.
- Notices: the engine's `records` signal (kind + version, no content) to the record's assignee; an
  AI's write applied without approval (update or attached create) is also the `ai_changed` notice to
  the assignee — what changed, the AI's reason, ［元に戻す］ (`notifications.md`).
- Kill switches, each from the next call (5 levels): the operator's stop file (the connector: every
  use of it; the business plugin: its own), the company's switch of either, the key's stop /
  「すべての鍵を止める」, the AI emergency stop (AI only), a field's `off` (the mapping), the
  records switch.

## Creates (milestone 4 G5, `services/plugin-operations.ts`; design §3-6, §4-4, §6-3)

- Two kinds (declaration: "Creates" above). **`log_meeting`** (attached to a deal, record route):
  the body's ACB words go to the declared `content` slots (`at` sent as epoch ms), associated to
  the deal's outside id with `association_type`. Its policy is `effectiveOperationPolicy` (the
  company's mapping `log_meeting: auto` with the acknowledgement, design §9 q17); `prior` → 409
  `APPROVAL_REQUIRED` from the service, which the routes turn into an approval request (202). A created meeting
  gets **no record**: the deal's ledger gets an entry without field changes
  (`entryWithoutChanges` on the engine's external entry, records.md), whose receipt names the
  meeting (`object: meeting`, its id, the operation). **`create_deal`** (a create of a record,
  its own route): `{ title, fields }` — title through the mapping's `title.from`, fields through
  `acbToExternal` (only `write: true` fields). **Never `auto`** (declaration, mapping, and
  `createPolicy` here): a direct request is always `APPROVAL_REQUIRED` (over HTTP: an approval
  request, 202), after every other
  check (who = may read the mapping's `visible_to_folder` + `who`); it is written only through
  `executeApproved`. The created deal becomes a record through the engine's external entry
  (server only, no file, folder `visible_to_folder`, linked in `plugin_external_links` like an
  import), its first ledger entry the requester's.
- **The correlation value**: the operation record (操作の控え) is written before the send with the
  outside properties to send, including `correlation_property` = **the operation's own id**
  (`acb_operation_id`, a unique-value property the owner makes in HubSpot). `external_id` is null
  until the answer (or a lookup) gives it; `record_id` is null for `create_deal` until the record
  exists (both set once — triggers, `migratePluginOperationCreates`).
- **Never re-sent.** Answer lost / 5xx / unreadable → `sent-unknown`, then looked up at once
  (`reconcileCreate`): the object's `get` with `idProperty=<correlation property>` (a unique
  value is found directly); a 400 there (not a unique identifier for that object) or no `get` →
  the declared `search` filtered by the value, **only `CREATE_SEARCH_DELAY_MS` (60 s) after the
  send** (HubSpot's search does not see a new object at once; before: reason `too-early`, nothing
  asked). Found → **ours** (the value proves it, unlike an update's `observed`): `applied`, reason
  `found-by-correlation`, settled like a confirmed create (record / ledger entry) and undoable.
  Not found → stays `sent-unknown`, reason `not-found` — never "does not exist". `POST
  …/reconcile` does the same while the plugin is stopped or off (collecting facts). The sample
  package's meetings have no `get` on purpose (the search path).
- **「もう一度作る」** (`recreate`, people only — the actor or an owner / admin): only for a create in
  `sent-unknown` / `not-found` not yet replaced, with `{ confirm: true }` after
  `outsideWords(…).recreateWarning` (409 `RECREATE_NEEDS_CONFIRMATION`); it looks once more, then runs the same
  input as a **new** operation (new correlation value) with every check of a direct run (a create
  needing approval stays 409); the old one gets `replaced_by`. The AI has no such route.
- **「作ったものを取り消す」** (`CREATE_UNDO_LABEL`; undo of a create, people only): an archive
  (`DELETE`, HubSpot's recycling bin) of the object an `applied` create made — its id came in the
  answer to ACB's own create or was found by ACB's correlation value — by the actor or an owner /
  admin, re-checked like a new write (stops, membership, `who`, the create not `off`), same
  connection and account, as a new operation (`undo`, `undoOf`); the record's ledger notes it.
  `outsideWords(…).createUndoNotice`: what HubSpot did after the create is not undone. An archive whose answer
  was lost: reconcile reads the object (`observed` when gone, who removed it not known).
- **Similar records** ("Similar records" below; `similarRecords(member, pluginId, operation, {
  title, meetingId })`, for the approval card, no route of its own).

## Similar records (owner decision 2026-11-02; `services/plugin-operation-similar.ts`)

Before a create of a record (`create_deal`) is approved, the approval card shows existing records
that may be the same, so duplicates are not made (div's anken-sync rule). Generic: the core names no
business type.

```yaml
# connector (hubspot): a read-only search — not an operation, never run directly
operations:
  search_deals:
    label: 似ている取引を探す
    kind: search
    object: deal                                                   # needs the object's `search` call
    counterpart: { object: company, property: associations.company } # optional: filter by the 相手's outside id
# business plugin (corporate-sales): on its create of a record
operations:
  create_deal:
    who: [viewer, ai]
    similar: { by: [counterpart, name], search: search_deals, status: stage }
```

- Declaration (any contract; contract 1 and 2 packages without it read as before):
  `similar.by` ⊆ `counterpart` / `name` (one or more, no repeats); `search` names a connector
  search (`kind: search`) on the **same object**; `status` a `choice` field of the record's type
  (its `option_labels` shown; absent → the record's state). Refused (`combineUse`): `similar` on
  anything but a create of a record, an unknown search, a search of another object, `by:
  [counterpart]` with a search that has no `counterpart`, a `counterpart.object` the business
  plugin did not make one of its types, a search listed in the business plugin's `operations`.
  A connector search takes only `label` / `kind` / `object` / `counterpart` (`object` / `property`;
  the property is an outside name — HubSpot's `associations.company`). Parsed into the connector's
  `searches` (not `operations`), resolved into the combined operation's `similar`.
- Without `similar`: `by: [name]` through the object's `search` call when it has one (milestone 4's
  behaviour) plus the title's words in ACB.
- Found, in this order, at most `SIMILAR_MAX` (5), each a live record of the create's type the
  member may read (an unreadable one does not exist — no count), not from an old connection:
  1. `counterpart`: records of that type linking to the request's 相手 — the 相手 of its meeting
     (`basis.meetingId`), its 名寄せ group as the member sees it (`identities.sameActor`: tied through
     records they read, `identity.md`) and the 相手 automatic matching would tie to it by its company
     domain as both read now (`keysTie`: both marked, both company, never a free-mail domain) — only 相手
     the member may read (the first 50 of them, newest first, counted after the read check: 2026-12-13,
     records.md "No leaks"; starting only from the meeting's 相手 the member reads and may follow, `identity.md`;
     a held 相手 — split off by a person — is neither widened by its domain nor reached through one; the domain
     widens only between marked 相手, `identity.md` "The mark");
  2. the connector's search (read only, the member's key and checks as any read; nothing written):
     `counterpart.property EQ <outside id>` for up to 2 of those 相手 that this plugin imported
     through the current connection, and `CONTAINS_TOKEN` on the mapping's title property for up to
     3 words of the title (≤ 5 filter groups); only hits already imported as this plugin's records
     come back (`matchedBy: outside`). The account is checked first; a search that cannot be asked
     leaves ACB's own records (`outside: unavailable`), never a refusal;
  3. `name`: records of that type whose title holds one of those words (the first 50 readable per word, after the read check).
  Each: title, status, `assignee` (when the type has that person field), last update, `matchedBy`.
- Someone who cannot run the create (cannot read its folder, `who`) gets its refusal with nothing
  asked outside. The card and 「同じ」: `approvals.md` (`same-as`).
- **Pending requests too** (owner decision 2026-11-06): next to these records the card lists other
  pending requests to create one (`ApprovalView.similarRequests`, built by the approvals service —
  not part of `similarRecords`): from the same source or sharing a word of the title, only those
  the viewer may read. A second request from the same source by someone who reads the first is not
  made at all (`approvals.md` "One pending create per source").

- Tests: `tests/unit/plugins.test.ts` 「similar records before a create of a record」 (the syntax and
  each refusal), `tests/integration/approvals.test.ts` 「similar records before a new deal」 (the
  meeting's 相手, the same domain, HubSpot's search by the company, an unreadable deal left out,
  「同じ」 by requester and approver, meeting linked, nothing created — mutation-checked),
  `tests/integration/plugin-operations.test.ts` (title search, a reader of no folder asks nothing),
  `client/tests/ui/approval-card.spec.ts` (approve disabled until chosen; 「同じ」 sends the record).

## The approval seam (milestone 4 G5; the approvals service builds on it)

`services/plugin-operations.ts` exports (built in `plugin-operation-approvals.ts`), for `services/approvals.ts` (G6) only — no route here:

- `prepareApproval(member, actor, pluginId, recordId | null, operation, input) → Outcome<{ payload:
  PluginApprovalPayload; approver: ApproverRule; folder }>`: every check of a direct run (record
  readable, `active()`, AI stop, `who`, the AI's reason, values translatable, version current,
  account) except the policy gate, which must say `prior` (`APPROVAL_NOT_NEEDED` when every field
  is `auto`; an `off` field is still 400). Reads the outside object now (update: `rawBefore` per
  property; a change seen is brought in and refused as stale) and builds the fixed payload
  (`shared/core/approvals.ts`; plugin version / fingerprint, mapping version, connection, account,
  record version, raw before / after, or the create's raw properties without the correlation
  value), approver = `approverFor`, folder = the record's (or `visible_to_folder`). Sends and
  writes nothing.
- `executeApproved(approver, requestedFor { userId, actorKind, conversationId, source? }, payload,
  reason) → Outcome<PluginOperationRecordView>`: a reason (`approvalReasonProblem`); the requester
  still a member (`REQUESTER_NOT_MEMBER`), the AI not stopped; the plugin running on the payload's
  package version, fingerprint, **mapping version** and **connection** / account (else 409
  `APPROVAL_STALE`); record readable and linked to the same outside object; `who` for the
  requester; the policy not `off` (`FIELD_NOT_WRITABLE` / `OPERATION_OFF`); for an update, the
  outside raw values **still equal `rawBefore`** (else 409 `CHANGED_OUTSIDE` with the current
  values, nothing sent), for an attached create the record's version unchanged. Then the
  operation record (`approved_by`) and the send of **exactly the payload's raw values** (never
  re-translated through the mapping); ledger actor = the requester (human or AI), a decision whose
  reason is the approver's, `receipt.approvedBy`. Never re-sent on a lost answer (as above).
  A remapping after approval makes the request stale (the mapping version is part of the fixed
  content), so "raw, not re-translated" is tested by the payload's own raw value.
- Approving itself (who may, the hash, once only) is the approvals service's (G6, `approvals.md`).
- `similarRecords(member, pluginId, operation, { title, meetingId })`: shown on a
  create-of-a-record approval card (only records the viewer may read).

## The gate of a step's run (plan C4 「業務×操作の関所」)

The server gate is the pair business plugin × operation, and inside a step's run also the step.

- An execution run (`ai-turns.md`, S10b) of a business plugin's step is named
  `<pluginId>__<step>` (`parsePluginRunStep`, `plugin-operation-checks.ts`; a plugin id has no `_`).
  Any other run step (minutes reading) and a consultation's token keep what they had.
- **Operations** (`stepRefusal`, first in `recordChecks` / `newRecordChecks`, so it also covers
  approval requests through `prepareApproval`): an AI whose token is bound to such a run may call
  only **its own plugin's** declared operations (`plugins.active` — so the company switch, the
  operator stop, the package and the connector apply), only when the step's `tools` include
  `plugin_operations`, and an operation that **asks first** (`asksFirst`: `reaches: external`,
  `moves_money` or creates a record — never `auto`, never `ok_from`, never direct) only when they also include
  `approvals`: it can only become an approval request (202), never be sent.
- **Approval requests, per field** (`approvalStepRefusal`, coordinator decision 2026-11-02): an
  operation that does not ask first may still write something whose policy is `prior` — a money
  field (`money: true`), any field or create the declaration or the company keeps `prior`. Inside
  a step's run that write becomes an approval request only when the step's `tools` include
  `approvals`; otherwise the direct call and the request (`prepareApproval`, checked first) both
  get the same `NOT_IN_STEP`, nothing asked or sent. A consultation or a core step: the direct
  call answers `APPROVAL_REQUIRED` and the request is made, as before.
- **Connector roles** (`createPluginRunGate` in `plugin-ai-tools.ts`, wired in
  `composition/plugins.ts`; routes call `connectorRoleRefusal(c, h, role)` from
  `routes/record-ai-auth.ts` before using a role): only the roles the step's `connector_roles`
  declare (`mail.read` as is, or a bare `mail` for all its operations), while the plugin is
  installed here, on, on the shelf and not stopped by the operator. No AI route uses a role yet —
  lanes A / B call it when they add theirs.
- **A core step's run** (minutes reading…, plan C5): a business plugin's reads only — any other
  operation is refused (`NOT_IN_STEP`) and the tool list shows reads only; what a まとまり gets
  from a meeting is the business plugin's own step (`plugin-steps.md` "After a meeting is read").
- Every refusal is one answer, 403 `NOT_IN_STEP` 「この手順では使えない操作です」, checked before
  anything else: it does not tell another plugin, another company's, a stopped one or an
  undeclared operation apart, and nothing is asked outside.
- **The AI's tool list** (`GET /api/records-ai/plugins`, `aiTools(member, scope, runId)`): a token
  bound to such a run lists only its plugin's operations its step allows (`stepAllowsOperation`,
  the gate's own rule; a run that cannot be read lists none; a core step's run, reads only); a consultation as
  before. The gate still decides each call.
- **Roles in an operation's `who`** (`mayRunAt(…, { pluginId, recordId })`): `role:<name>` is the
  plugin's role held on the operation's record (its まとまり's override, else the company's; a
  create of a record not made yet: the company's), through `pluginRoles.holdsForPlugin`, bound
  with `pluginOperations.useRoles` in `composition/plugins.ts`; a delegate (`actsFor`) stands in
  for an absent holder. Unbound or unassigned: nobody.
- The step is the installed version's, narrowed by the run's pinned version (C5, `plugin-steps.md`:
  `usePinnedSteps` / `runStepOf`); a stopped or missing pinned version refuses every call.
- Test: `tests/integration/plugin-run-gate.test.ts` (a step without `plugin_operations`, another
  plugin's / not installed here, asks first without `approvals` then only a request, money
  (`moves_money`) never direct and only a request in a step, a `prior` write of an operation that
  does not ask first only with the step's `approvals`, the tool list per step, `role:` in an
  operation's `who` (company / まとまり / delegate), the step's
  roles only, the switch and the operator stop, a consultation unchanged, a core step reads only) —
  mutation-checked.

## 「HubSpot に聞いて確かめる」 (P8, `services/plugin-mapping-check.ts`)

- `POST /plugins/:pluginId/mapping/check { text? }` (owner/admin; 404 for a plugin not installed):
  a business plugin's; the text being edited (or the mapping in force) parsed for this company like a save (400
  `MAPPING_INVALID` + `errors`), then each mapped object's declared `properties_list` read through
  the connector and `checkMappingAgainstProperties` applied → `PluginMappingCheck` (per object
  `errors` / `warnings`, sentences only). The answer is read by the wire's `propertyList`
  (HubSpot's `{ results: [{ name, type, calculated, modificationMetadata.readOnlyValue, options,
  externalOptions }] }`; owners are `externalOptions`, translated by `people`).
- It works **before the plugin is on and before its auto fields are acknowledged** (checking
  comes first): `plugins.forChecking` requires the business plugin's install and its connector's
  (neither stopped by the operator, the same package fingerprints, a version it accepts) and a
  usable company key (else 409 `PLUGIN_NOT_READY` + `problem`) —
  asked again as the connector's precheck with the caller's role. It writes nothing (no mapping
  version, no account binding, no record).
- HubSpot not reachable (key refused, missing scope, 429 / 5xx after the read retries…) →
  `reachable: false` + a fixed `reason`; the mapping can still be saved (design §1-5).
- Test: `tests/integration/plugin-mapping-check.test.ts` (against the fake HubSpot: findings
  of each kind right after install, nothing written, owner/admin only, the operator's stop and
  an invalid text send nothing, a refused key → not reachable and the key nowhere).

## The admin pages 「業務」 and 「つなぎ先」 (P8; split 2026-12-04, 管理画面の整理 段1)

- **Two places** (owner decisions D1・D7): 「業務」 (`/companies/:id/business`, `[pluginId]`; `admin/src/components/business/`)
  lists the business plugins and opens one (version, on / off, connection line, roles, steps, mapping, import, history);
  「つなぎ先」 (`/integrations`, `[pluginId]`; `connector-detail.tsx`) lists the connectors only (version, key, readers,
  on / off, history) and keeps Google / Slack / 「つないでいるサービス」 below. A business links to its connector's page; a
  connector names no business setting. Opening a package's id at the other place `router.replace`s to its own. The
  connectors' list says once that the businesses moved (「業務を開く」). 「読める人」 shows only when the server's
  `requiresReadScope` is not false. Shared parts: `admin/src/components/plugins/plugin-parts.tsx`. Menu: 業務 just above
  つなぎ先, owners / admins only. Tests: `admin/tests/integrations.test.tsx` 「業務 and つなぎ先 in two places」 (mutation-checked).
- **The layout** (the owner's approved mock, 2026-12-04): both lists are tables (名前 · 状態 · … · 最後に動いた · ›; 最後に動いた =
  a business's newest work, a connector's newest event, else —); a page is `DetailShell`
  (`admin/src/components/plugins/detail-shell.tsx`: breadcrumb, title and state, a secondary action, tabs addressed by
  `?tab=` — an unknown one falls back to the first —, content at `max-w-5xl`) with settings cards of label-left /
  control-right rows (`SettingsCard`, `SettingRow`; a card's own save in its footer; 危険な操作 red-framed). 業務: 概要 ·
  見られる人 (one in use with `types` in any version) · 役割 · 手順 · 読み替え表 (a use with records only) · 設定 (版, 使うつなぎ先, 止める) · 履歴. つなぎ先: 概要 (on / off, 使っている業務)
  · 鍵と接続 · 読める人 (「このつなぎ先には要りません」 when `requiresReadScope` is false) · 履歴.
- **「動くまでの準備」** (段4, owner decision D4; the approved mock): `admin/src/lib/setup-path.ts` (pure) turns the server's
  answers into rows — 業務の版・オン; 見られる人 (`todo` until chosen, though it runs); the connector's own rows (`connectorRows`, also its page's 「使えるまでの準備」): 入れる,
  版を選ぶ (not done on `connector-mismatch` / `not-on-shelf` / `package-changed`), 鍵 (the install's `keyId`, a company key
  of the service, `active`, no key problem — never done because the problem said only `off`), 読める人 (`na` when
  `requiresReadScope` is false), オン (on and no problem); 読み替え表 (only on `mapping-invalid` / `auto-not-acknowledged`);
  役割 (`recommended`: it runs without; counted only once done); each kind with `startOn`; 受け口 (`na` for a connector
  that reads its list, needed for one that only takes an endpoint; no row when an older server does not say).
  「n / m 済み」 leaves `na` out; the next step is the first `todo`; nothing stored. The card says the connection's stop
  once; 「いまの動き」 (today's works / cap, waiting events, stops apart from the setup) and 「使うつなぎ先」 sit beside it.
  The lists' 準備 and ホーム's 「準備が残っている業務」 use the list answers only (readers and endpoint left out). Tests:
  `admin/tests/setup-path.test.ts`, `integrations.test.tsx` 「動くまでの準備」 — mutation-checked.
- **A connector's key on its page** (段2, owner decision D3): 「鍵を登録する」 is the same `KeyForm` and `POST /broker/keys`
  with the service and host fixed to the connector's (`fixedService`; a built-in or registered service keeps its own
  hosts); the answer's `createdKeyId` is chosen in 「鍵」 — never guessed from the list; nothing chosen without it — and
  saving (`PUT /plugins/:id`) stays the admin's press. The key in use (`install.keyId`, the one key even when the service
  has others): 「鍵の中身を入れ替える」 (`PUT …/secret`, `ReplaceForm`) and 「鍵を止める／再開する」 (`PATCH { status }`).
  「API キー」 stays the list of every key; a company key a connector uses says 「つなぎ先「X」で使っています」 with a link.
  Tests: `admin/tests/integrations.test.tsx` 「a connector's own key」, `admin/tests/key-broker.test.tsx` (mutation-checked).

- Owner/admin only (menus `business` and `integrations`; others see the lock and load nothing). Per package:
  version and company key (the key by its name and last 4 from `GET /broker`; never a value),
  on / off (off with a confirmation; the server's `problem` in plain words), the mapping as a
  table (ACB field by its Japanese name from the business plugin's types — `PluginDetail.labels` — with
  the identifier in small print, outside property, 「書き戻さない（閲覧のみ）」 / 「承認が要る」 / 「自動で書き戻す」;
  the stage offers 「自動で書き戻す」 only when the mapping names `closing_stages`, with the line
  「自動にしても、受注・失注にする（そこから戻す）ときは承認が要ります」, else 「受注・失注になる段階
  （closing_stages）を書くまで、自動にはできません」 — `autoUnavailable` / `closingNote`) or as YAML for advanced use, versions with 「この版に戻す」,
  「HubSpot に聞いて確かめる」 on the text being edited, import with its report (and
  「新しいつなぎ先として始める」 after `ACCOUNT_CHANGED`), the history.
- The table edits the YAML (`admin/src/lib/integrations.ts`): parsed with `yaml-lite`, one field
  changed, written back (`mappingToYaml`, read back unchanged by the strict reader; comments
  are not kept). Writing back always states the field's `policy` explicitly.
- `auto` is saved only through the server's 400 `AUTO_NEEDS_ACKNOWLEDGEMENT`: the page lists
  the fields, asks for the acknowledgement checkbox (`outsideWords(…).autoAcknowledgement`) and resends with `acknowledgeAuto`.
- The practice HubSpot is said on the page (`practice` of the service in `GET /broker`).
- Connector and business are separate entries (owner, 2026-11-01). A connector shows version,
  key, 「<HubSpot> を読める人」 and on / off (off: every business using it stops its exchange); no
  mapping or import, and it names no business. A business shows version and on / off and, when it
  uses a connector (`PluginPackageView.connector`), whether it is connected: 「HubSpot とつながって
  います」 / 「HubSpot との行き来は止まっています：<reason>。記録はそのまま使えます。」
  (`connector-*` and key problems, `CONNECTOR_PROBLEMS` in `admin/src/lib/integrations.ts`; its
  badge stays 「使っています」; the line is amber when the admin has to act — `connector-stopped` —
  `connectionLineTone`, design-system.md 「止まっている」の色), before install what the exchange needs; and its mapping and import.
  `CONNECTOR_REQUIRED` shows the server's sentence; 「新しいつなぎ先として始める」 on a business's
  import renews the connector's connection. A business inside ACB only shows version and on / off.
- **The mapping and the import only for a use with records**: `PluginPackageView.connector.records`
  (`packageView`, `server/src/services/plugin-views.ts`) is true when the business's use of the
  connector has `objects` or `operations` or the package has a recommended `mapping.yaml`. A use of
  calls alone (contract 3, e.g. `sample-portal-care`) is false: no 読み替え表, no 取り込む, and its
  words say it reads — on / off 「オフにすると、この業務が <service> を読むことも、次の1回から止まります。」,
  before install 「<service> を読むには、「<service>」（<version> 以上）も使い始めて…」 — never
  取り込み・書き戻し. An answer without `records` (an older server) is read as true.
- **What the server decides, carried to the admin as is** (管理画面の整理 段0, 2026-12-04; additive, optional fields of
  `PluginPackageView`, from that version's declaration): `requiresReadScope` (a connector whose service goes through the
  relay; false for a contract-3 connector — `closesRelay` in `plugin-relay-scope.ts`, the one rule `closedConnector` and
  `relayClosed` use — and for a business), `intake` (a connector: `webhook` = `outsideWebhookPossible`, the same rule as
  `WEBHOOK_NOT_POSSIBLE`; `polls` with their `every`) and `works` (a business: each kind's name, label and `startOn`). The
  page never rebuilds these from a contract number; absent (an older server) means not known. Tests:
  `plugin-calls.test.ts` 「what comes back」, `plugins.test.ts`, `outside-works.test.ts` 「the admin pages read one plugin's share」.
- **The outside system is the connector's label** everywhere on a business's page (the mapping's
  「<service> の項目」, 「<service> に聞いて確かめる」, the check's answer, the auto acknowledgement's
  dialog, the import report); 「HubSpot」 appears only where the label is HubSpot (and in the page's
  general introduction as an example).
- **The line under a business's name**: its declared `description` when it has one; else, with
  records, 「案件や顧客などの記録を扱う業務です（外のサービスとは「<service>」でつなぎます）」, for calls
  alone 「外のサービス「<service>」を使う業務です」, without a connector 「…（外のサービスにはつなぎません）」.
- No jargon on screen (no プラグイン / 型 / オントロジー; test).
- Tests: `admin/tests/integrations.test.tsx` (「a business names its own outside service…」:
  calls alone shows no mapping, import or HubSpot; a mapping on another service names it —
  mutation-checked); `records` in `server/tests/integration/plugin-calls.test.ts`; the requests in
  `server/tests/integration/admin-contract.test.ts`.

## The app (P7): the AI's tools and the chat card

- `GET /api/records-ai/plugins` (record token; `plugins.aiTools`): the running business plugins'
  connector operations the member's AI may call (`id` the business plugin, `label` the outside system) — `who` lists `ai`, and with a `read` token (Codex) no
  update or create; an update lists the fields it may write now (`auto` / `prior`; `off` never);
  a create (milestone 4) its policy now (`off` left out), its content slots or — creating a record
  — its fields. `client/electron/records/tools.ts` `pluginToolSpecs` turns each into a tool on
  the `acb_records` server (`corporate-sales__update_deal`, `corporate-sales__refresh_deal`,
  `corporate-sales__log_meeting`, `corporate-sales__create_deal`), generated each turn like the type
  tools (the minutes app's first message names them by their ending, `minutes.md`),
  called with the turn's record token. The app drops writes for a read token too
  (`client/tests/plugin-tools.test.ts`). The create tools say a create is **never re-sent** (an
  `unknown` outcome: do not call again — a duplicate) and that needing approval makes an approval
  request (`approval-requested`: nothing made until a person approves; the AI cannot); `create_deal`'s tells the AI to look for similar records first.
- The update tool's `note` is required for a `decision` operation; its description tells the AI to
  draft the reason from the consultation and cite the message it rests on (optional `basis {
  meetingId, quote }` for the approval card), that one approval field makes the whole request an
  approval request, and **never to claim success unless the outcome is
  `applied`** (an `unknown` result is not re-sent; the member checks).
- The outcome becomes a card in the reply (`client/shared/plugin-operations.ts`, data part
  `data-plugin-operation`, stored with the message as `pluginOperations`;
  `src/features/chat/components/PluginOperationCard.tsx`). Outcomes, only what is known:
  `applied` (before → after per field, 「AI が記録」 when the AI asked), `unchanged`, `refused`
  (ACB's checks; nothing changed), `not-sent` (HubSpot refused or could not be read), `conflict`
  (changed first; the values there now), `unknown` (answer lost, a 5xx, the app could not reach
  the server — never "updated"), `observed` (HubSpot shows it, not confirmed as ACB's; no undo).
  The AI is told the same (`aiSummaryOf`). A choice is shown by its type's `option_labels`
  (「A（高）」, not `a`): the server sends them with the AI's fields (`optionLabels`) and with every
  operation answer (`valueLabels`); the card shows them and the AI gets `…Shown` values next to
  the raw ones (plus the record's title).
- 「変更前の値を書き戻す」 on an applied card: the person's own action through IPC
  `pluginOperations:undo` (`client/electron/features/plugin-operations/ipc.ts`) with the
  member's **session**, never the record token, and the consultation as `conversationId`. The
  card always states that HubSpot workflows and notifications are not undone. An unknown card
  offers 「もう一度確かめる」 (`pluginOperations:reconcile`). The card does not re-read the
  operation on its own: after a restart the server answers the button (`NOT_UNDOABLE` when it was
  already written back).
- A create's card (`kind: 'create'`): what was made — title, time (the member's clock), outcome;
  never the body — 「<HubSpot> に作りました」 with 「作ったものを取り消す」 (the server's `undoLabel`);
  unknown → 「<HubSpot> に作れたか分かりません… HubSpot で確かめてください」 and 「もう一度確かめる」;
  `APPROVAL_REQUIRED` → `needsApproval`, 「作っていません。…」 (only from an older server; a current
  one answers `approval-requested`, which becomes the approval card instead of this one:
  `approvals.md`). 「もう一度作る」 (milestone 4 G9): once
  「もう一度確かめる」 answers `recreatable` (HubSpot did not show it), the card offers the button;
  pressing it sends IPC `pluginOperations:recreate` without `confirm`, shows the server's
  `outsideWords(…).recreateWarning` (409 `RECREATE_NEEDS_CONFIRMATION`) with 「確かめたので作る」 / 「やめる」, and
  only then sends `confirm: true` — the person's session, never the record token
  (`client/tests/plugin-tools.test.ts`).
- No jargon on the card (no 型 / プラグイン / オントロジー); the outside system is named by its
  label (HubSpot).

## Not yet (later PRs of milestone 3)

P9
staging (compose wiring of `PLUGINS_DIR`). Milestone 4: approval requests and their card (G6, on
the seam above), the 「もう一度作る」 button and similar records on a screen. `add_note` runs like
`log_meeting` (an attached create) but div does not use it. The real packages live in
private repositories ("Where packages come from"): `hubspot@0.3.0` (the connector) and `corporate-sales@0.2.0`
(「法人営業」: deal / customer, `connector: hubspot >= 0.3.0`, its recommended mapping). Its flows
(screens, actions) come with milestone 5. A business plugin uses one connector; a second one (Google
for 法人営業) would need `connector` to become a list — not before it is needed.

## Tests

`server/tests/unit/plugin-shelf.test.ts` (packages that are not data or do not pass are refused
naming only the folder; fingerprint; `available_to`; the stop list read per call, fail closed),
`server/tests/integration/plugins.test.ts` (another company's package = 404 and nothing written;
owner/admin only; keys of another company / service refused; members only, no private folder;
versions and restore; read-only relay on; no key value anywhere; every kill switch on the next
call; the managed relay: no writes from old tokens or after turning off, declared searches only,
no reads for those who cannot see the cards, the switch locked), `tests/unit/company-data.test.ts`
(handle isolation and the triggers, external links per company / connection / account),
`server/tests/unit/plugin-connector.test.ts` (declared calls only, plain ids, key only in its
header, read retries and caps, writes never re-sent, lost write = unknown, precheck after waits),
`server/tests/integration/plugin-import.test.ts` (against the fake HubSpot: no file / commit,
external ledger with receipt, declared calls only, no key anywhere, visibility, refresh only when
readable, one run per company, a stop between requests, another account and a new connection,
the records switch, deleting the key), `server/tests/integration/plugin-operations.test.ts`
(end to end against the fake HubSpot behind the practice redirect: the AI's update with its
reason and the person's 「変更前の値を書き戻す」, the AI cannot undo, Codex reads only, prior / stage /
mixed write nothing, who and read checks, a change in HubSpot before (brought in, refused) and
after (not written back), raw previous values after a remapping, a policy changed while waiting,
one PATCH for two simultaneous requests, a lost answer never re-sent and `observed` not undoable,
a 5xx `sent-unknown` and reconcile while off, every stop on the next call, a new connection never
undone through; milestone 4: log_meeting `prior` by default, `auto` only acknowledged, the AI's
meeting on the deal with the correlation value and its archive, a lost create never re-sent and not
searched before 60 s then found by its value, not found stays unknown also while off, 「もう一度作る」
only after that and confirmed, create_deal never without approval (route, AI, read token, forged
policy), similar records only readable, prepareApproval / executeApproved for create_deal and stage
(changed outside, mapping version, connection, field off, raw values sent, requester as actor), no
key in operation records or ledger), `tests/unit/plugin-schema-migrations.test.ts`, permission matrix
rows + `CROSS`, `company-scoped-sql.test.ts` (`HANDLE_TABLES`) — each guard mutation-checked.
Connector and business (owner, 2026-11-01): `tests/unit/plugins.test.ts` 「a connector is a shared
part; a business plugin uses it」 (what each refuses and where it belongs, the old shapes, `connector`
syntax, the use refused for another / older connector or what it lacks, **only declared operations
and objects in a combination**, core type names), `tests/unit/plugin-shelf.test.ts` (read on their
own, old shapes refused, `available_to` each on its own), `tests/integration/plugins.test.ts`
「two roles」 and the kill-switch test (connector alone, business types at once, connector off /
stopped / too old → `connector-*` while the business stays on, `PLUGIN_WOULD_STOP` dependents,
`TYPE_OWNED_ELSEWHERE`, `NOT_A_CONNECTOR` / `NOT_A_BUSINESS`, `CONNECTOR_REQUIRED`, the old version's
way out), `tests/integration/plugin-import.test.ts` 「two business plugins on one connector…」 (import,
refresh, operations, undeclared operation, similar records) — mutation-checked; integration tests key
the mapping / import / operations by `sample-sales` and the key / read scope / switch by `sample-hub`
(`tests/helpers/plugin-packages.ts`).
Contract 3: "Contract 3" above. Contract 2: `server/tests/unit/plugin-contract-v2.test.ts` with `fixtures/plugins/sample-flow`
(roles, settings, both step starts, an overridable procedure, ui, upgrade; contract-1 fixtures read
as before and every flow key / folder / `role:` refused on them and on connectors; unknown keys at
every level; conditions, cron, `runs_on`, scripts, outside entries; settings that branch or break
their bounds; types / states / files of steps, frames and upgrade points; the Skill override and
the tool ceiling; fingerprint v2 and the signature slot), `tests/unit/plugin-shelf.test.ts`
「contract 2」 (v1 unchanged for contract 1, v2 changes with one byte and ignores the signature,
`scripts/` and other files refused, the v2 folders and a signature refused on contract 1).
`server/tests/unit/plugins.test.ts` with `server/tests/fixtures/plugins/` (connectors `sample-hub`
— the fake HubSpot's —, `sample-crm` — a HubSpot-shaped fictional CRM — and `sample-desk` — a
read-only company connector of another shape; the business plugins using them `sample-sales`,
`sample-crm-sales` with its recommended mapping, and `sample-support`):
unknown / program / destination / key / approval keys, contract, one https destination, unsafe
paths and methods, external never auto (declaration, mapping, run time), type names without a
layer, server-only types, `available_to`, translation both ways and per company, unambiguous
write-back, the property check — each guard mutation-checked.
