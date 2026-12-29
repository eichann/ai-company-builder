/**
 * API contract of connector plugins (milestone 3, `.claude/rules/plugins.md`):
 * the shelf as a company sees it, the company's install, its mapping
 * versions and history. Owner/admin only (the admin page 「つなぎ先」, P8).
 * No answer ever holds a key value: an install names the key by id.
 */
import type { JobState } from './jobs'
import type { ComputeItemKind, ComputeValueKind } from '../core/plugin-compute-declaration'
import type { ProgramInputKind } from '../core/plugin-program-declaration'
import type { PluginWriteState, SendFailureKind } from '../core/send-outcome'
import type { FieldPolicy, OperationKind, OperationReach, PluginKind, PluginRole, PluginStepProcedurePin, PluginStepStart, UndoKind } from '../core/plugins'

/** Why a company's plugin cannot run now (each kill switch and each missing piece). */
export type PluginProblem =
  /** Turned off by the company's owner/admin (or never turned on). */
  | 'off'
  /** Stopped for every company by the operator (`<PLUGINS_DIR>/stopped`). */
  | 'stopped'
  /** The installed version is not on the shelf for this company (removed, or no longer available to it). */
  | 'not-on-shelf'
  /** The package on the shelf changed since an owner/admin chose it (fingerprint): choose the version again. */
  | 'package-changed'
  /** No company key chosen, or it was deleted, or it is not a company key of the plugin's service. */
  | 'no-key'
  /** The chosen key is stopped (「鍵を止める」 / 「すべての鍵を止める」). */
  | 'key-stopped'
  /** The key may not be sent to the plugin's destination (its hosts). */
  | 'key-destination'
  /** No mapping, or the mapping in force no longer passes the checks. */
  | 'mapping-invalid'
  /** A field would write automatically without the recorded acknowledgement (no HubSpot workflow is triggered by it). */
  | 'auto-not-acknowledged'
  /** A business plugin: the connector it uses is not installed (or not at a version it accepts, or no longer on the shelf). */
  | 'connector-missing'
  /** A business plugin: its connector is installed but does not run (off, stopped by the operator, its package changed). */
  | 'connector-stopped'
  /** A business plugin: the installed connector version lacks an object or operation it uses. */
  | 'connector-mismatch'
  /** A business plugin that uses no connector: it works inside ACB only (no import, mapping or operations). */
  | 'no-connector'
  /** A connector asked for what only a business plugin has (import, mapping, operations on records). */
  | 'not-a-business'
  /** A business plugin left off when it was first turned on: records already share a key its version makes only one (`unique`). */
  | 'unique-overlap'

export interface PluginOperationView {
  name: string
  label: string
  kind: OperationKind
  reaches: OperationReach
  undo: UndoKind
}

export interface PluginPackageView {
  id: string
  label: string
  version: string
  kind: PluginKind
  /** `connector` (talks to one outside system, owns no type) or `business` (owns types, may use one connector). */
  role: PluginRole
  description: string | null
  /** The key broker's service whose company key it uses ('' for a business plugin). */
  service: string
  /** The one destination host ('' for a business plugin). */
  host: string
  scopes: string[]
  operationScopes: Record<string, string[]>
  /** The types it owns (a business plugin); a connector owns none. */
  types: string[]
  /**
   * A business plugin: the connector it can use and the oldest version it
   * accepts (the connector's label from the shelf as this company sees it;
   * the id when not there). null for a connector and for a business plugin
   * that works inside ACB only. `records`: its use of the connector imports
   * and writes back records (objects, operations or a recommended mapping:
   * the admin shows the mapping and the import); false for a use of calls
   * alone (contract 3), which has neither.
   */
  connector: { id: string; minVersion: string; label: string; records: boolean } | null
  operations: PluginOperationView[]
  fingerprint: string
  /** Stopped for every company by the operator. */
  stopped: boolean
  /**
   * A connector whose service goes through the relay (contracts 1–2): it needs 「<service> を読める人」 to turn on.
   * False for a contract-3 connector (the relay is closed to it) and for a business plugin. Absent from an older server.
   */
  requiresReadScope?: boolean
  /**
   * A connector: how its events can reach ACB, from this version's declaration. `webhook`: an endpoint may be made for
   * it (the same rule as `WEBHOOK_NOT_POSSIBLE`; whether one exists and works is the endpoint's own `problem`). `polls`:
   * the lists ACB reads, and how often. Absent for a business plugin and from an older server (then: not known).
   */
  intake?: { webhook: boolean; polls: Array<{ name: string; every: string }> }
  /**
   * A business plugin: its kinds of work about one outside subject, from this version's declaration (`startOn`: the
   * connector's events that start one; empty: only a person starts one). Empty for a connector. Absent from an older server.
   */
  works?: Array<{ name: string; label: string; startOn: string[] }>
}

export interface PluginInstallView {
  version: string
  enabled: boolean
  keyId: string | null
  mappingVersion: number
  /** The connection: a new one when the outside account changes (a key rotation keeps it). */
  connectionId: string
  /** The outside account (HubSpot's portal id), known after the connector's first call. */
  accountId: string | null
  /** First turned on: from then on the relay only reads this service for the company, even when the plugin is off. */
  managedSince: string | null
  updatedAt: string
  updatedBy: string
  /** null = it runs; otherwise the first reason it does not. */
  problem: PluginProblem | null
  /** The outside service refuses the key in use (the connector's own, or a business's connector's), until a call goes through again. */
  keyRefused?: true
  /** Whom the people tables of the mapping in force name; absent when there is none, or it cannot be read now. */
  mappingPeople?: PluginMappingPerson[]
}

/** Someone a mapping's people table names; `gone`: not in the company any more (read as nobody until the row is fixed). */
export interface PluginMappingPerson { id: string; gone: boolean }

export interface PluginListItem {
  id: string
  /** The shelf's versions this company may use (oldest first); empty when none is (any more). */
  versions: PluginPackageView[]
  install: PluginInstallView | null
}

export interface PluginFieldPolicyView {
  operation: string
  object: string
  field: string
  policy: FieldPolicy
  /** `policy` is `auto` for a person's write; an AI's asks its person first (`ai_prior`, whatever the mapping says). */
  aiAsks?: true
}

export interface PluginDetail {
  plugin: PluginListItem
  /** The mapping in force (YAML), null before one exists. */
  mapping: { version: number; text: string; createdAt: string; createdBy: string } | null
  mappingVersions: Array<{ version: number; createdAt: string; createdBy: string }>
  /** What each written field does now (auto / prior / off), from the mapping in force. */
  policies: PluginFieldPolicyView[]
  /** Per mapped object: its record type's name and each field's (from the installed package's types; empty before install). */
  labels: Record<string, { label: string; fields: Record<string, string> }>
  /** Why the mapping in force does not pass, when it does not (Japanese sentences). */
  mappingErrors: string[]
  /** Who confirmed, per automatically written field and its outside property, that no HubSpot workflow is triggered by it. */
  autoAcknowledgements: Array<{ field: string; property: string; by: string; at: string }>
  /** Latest first (50). `change` is JSON without any secret. */
  history: Array<{ action: string; at: string; by: string; change: unknown }>
  /** Who may read the outside system through the relay, for the current connection (empty = nobody; required to turn on). */
  readScope: PluginReadScopeView
}

/**
 * A connection's relay read scope (owner, 2026-10-31): departments (members who
 * can read the department's folder) and members, by id. No filtering by record
 * inside it; writes never go through the relay.
 */
export interface PluginReadScopeView {
  departmentIds: string[]
  userIds: string[]
}

/** One object's part of an import run (`POST …/import`, P5). */
export interface ImportObjectReport {
  seen: number
  created: number
  updated: number
  unchanged: number
  /** The mapping's `max` stopped the run before the outside system's last result. */
  truncated: boolean
  /** Field names (never values) the mapping could not translate, with counts. */
  problems: Record<string, number>
}

/** What an import run did — as it happened, never "all synchronised" (review §6.8). Also kept in the history (`import`). */
export interface ImportReport {
  status: 'complete' | 'truncated' | 'stopped' | 'failed' | 'timed-out'
  /** Why it stopped or failed (a fixed word), else null. */
  reason: string | null
  objects: Record<string, ImportObjectReport>
  startedAt: string
  finishedAt: string
}

/**
 * 「HubSpot に聞いて確かめる」 (P8): a mapping checked against the outside
 * system's real property list (`checkMappingAgainstProperties`). Sentences
 * and fixed words only — never a key, never the outside system's answer.
 */
export interface PluginMappingCheck {
  /** false: the outside system could not be asked (the mapping can still be saved). */
  reachable: boolean
  /** Why it could not be asked (a fixed word: key-rejected, not-permitted, rate-limited, server-error, …), else null. */
  reason: string | null
  /** Per mapped object that has a property list: what does not match (errors) or deserves a look (warnings). */
  objects: Record<string, { errors: string[]; warnings: string[] }>
  checkedAt: string
}

/** A value of an ACB field, as the operation records keep it. */
export type PluginFieldValue = string | number | boolean | null

/**
 * An operation record (操作の控え) as its record's readers see it (P6/P7):
 * the answer of a typed operation, of 「変更前の値を書き戻す」 and of
 * reconciling. Never holds an outside value the mapping did not translate.
 */
export interface PluginOperationRecordView {
  id: string
  operation: string
  /**
   * The record written, or the one a create is attached to (log_meeting: the
   * deal); for a create of a record (create_deal), null until it exists.
   */
  recordId: string | null
  /** update / create (milestone 4) / undo (also the archive of a create). */
  kind: 'update' | 'create' | 'undo'
  /** The record's title now (null when it has none). */
  recordTitle: string | null
  /** pending / sent-unknown / external-ok / applied / observed / failed. */
  state: PluginWriteState
  /**
   * The ACB fields and values asked for; for a create, what it carries in ACB
   * words (log_meeting: `title`, `at`, `body`, `outcome`; create_deal: `title` and its fields).
   */
  fields: Record<string, PluginFieldValue>
  /** For an applied write: each field's value before → after, from its ledger entry. */
  changes: Array<{ field: string; before: PluginFieldValue; after: PluginFieldValue }> | null
  /** How the values of these fields are shown (a choice's `option_labels`): field → value → label. */
  valueLabels: Record<string, Record<string, string>>
  /** Who asked: a person or their AI (the credential decided). */
  actorKind: 'human' | 'ai'
  /** Why it is in its state (`rate-limited`, `not-observed`, `observed-actor-unknown`, …); not the AI's note. */
  reason: string | null
  /**
   * Only an applied update or create (ACB's own confirmed write — for a create
   * also one found again by its correlation value) not undone yet.
   */
  undoable: boolean
  undoLabel: string
  undoNotice: string
  undoOf: string | null
  undoneBy: string | null
  /** A create made again after a lost answer (「もう一度作る」): the new operation. */
  replacedBy: string | null
  /**
   * A create whose answer was lost and which reconciling did not find: a person
   * may make it again (「もう一度作る」, with a warning; a new operation).
   */
  recreatable: boolean
  /** Approved by a person (milestone 4) — their id; null for a direct run. */
  approvedBy: string | null
  recordVersion: number | null
  createdAt: string
}

/** A written field of an operation, for the member's AI (P7). */
export interface PluginAiField {
  name: string
  label: string
  kind: string
  /** A choice field's options (ACB words). */
  options?: string[]
  /** How the options are shown to people (value → label), when the type says. */
  optionLabels?: Record<string, string>
  /** `auto` writes at once; `prior` needs a person's approval (refused with APPROVAL_REQUIRED for now). `off` fields are not listed. */
  policy: 'auto' | 'prior'
}

/** An operation the member's AI may call (P7: one tool each). */
export interface PluginAiOperation {
  name: string
  label: string
  kind: 'read' | 'update' | 'create'
  /** The ACB record type the operation acts on (a create attached to a record: that record's type; a create of a record: the new one's). */
  recordType: string
  /** The AI must give a reason (drafted from the consultation, citing its basis). */
  decision: boolean
  /** For an update, and a create of a record: the fields it may write now (none `off`). */
  fields: PluginAiField[]
  /** A create (milestone 4): its policy now — `auto` runs at once, `prior` needs a person's approval. */
  policy?: 'auto' | 'prior'
  /** A create attached to a record (log_meeting): the content slots it takes (`title`, `body`, `at`, `outcome`). */
  content?: string[]
  /** A create that makes a new record (create_deal): no record id is given. */
  createsRecord?: boolean
}

/** A contract-3 call the member's AI may ask (one tool each; a document's page, list and search are one each). */
export interface PluginAiCall {
  name: string
  /** A document's part; null for a read or a search. */
  part: 'page' | 'list' | 'search' | null
  label: string
  inputs: Array<{ name: string; kind: 'id' | 'text' | 'number' | 'boolean' | 'date'; required: boolean; label: string | null }>
  /** A list or search with a next page: the tool takes `cursor`. */
  cursor: boolean
}

/** A 業務の関数 the member's AI may ask (one tool each): its label, the values it takes and what it answers. */
export interface PluginAiCompute {
  name: string
  label: string
  inputs: Array<{ name: string; kind: ComputeValueKind; label: string | null }>
  /** `of`: what each value of a list's items is. `label`: what a person calls it (absent: not declared, or an older server). */
  outputs: Array<{ name: string; kind: ComputeValueKind | 'list'; of?: Record<string, ComputeItemKind>; label?: string }>
  /** It reads records, so a text in its answer may be outside text. */
  readsRecords: boolean
  /** This server puts its answer into a record's fields itself (`computed` on the AI's writes); absent: an older server, which would not look at it. */
  intoRecords?: true
}

/** The company's running connector plugins, as the member's AI may use them (GET /api/records-ai/plugins). */
/** A plugin's program the member's AI may run (plugin-program-declaration.ts): the app runs `file` of its kept package of `version`. */
export interface PluginAiProgram {
  name: string
  label: string
  description: string | null
  inputs: Array<{ name: string; kind: ProgramInputKind; label: string | null }>
  file: string
  version: string
}

export interface PluginAiTools {
  /** `calls`, `computes`: absent from an older server, ignored by an older app. */
  plugins: Array<{ id: string; label: string; operations: PluginAiOperation[]; calls?: PluginAiCall[]; computes?: PluginAiCompute[]; programs?: PluginAiProgram[] }>
}

/** What came back from one read of a contract-3 call. Only what the declaration's `returns` names. */
export interface PluginCallAnswer {
  outcome: 'ok' | 'failed'
  call: string
  part: 'page' | 'list' | 'search' | null
  /** A read or a page: its fields. A value wrapped `{ outsideText, instructionLike }` is outside text. */
  data: Record<string, unknown> | null
  /** A list or a search: its entries. */
  items: Array<Record<string, unknown>> | null
  /** The next cursor of a list or a search. */
  next: string | null
  /** A page: the link to cite. */
  cite: string | null
  /** Answer fields nobody declared: left out, counted. */
  dropped: number
  /** `failed`: the core's failure class, and the outside's code when it gave one. */
  failure?: 'temporary' | 'permission' | 'bad-input' | 'unknown-result'
  code?: string
  /** `failed`: the stage, kind and status (never a body, header or key), so an admin can tell a gateway's 403 from a lost connection. */
  details?: PluginCallFailureDetails
}

/**
 * Why a contract-3 call (or the account check before it) did not give what was needed:
 * `reason` the stage, `kind` the connector's (`not-sent`, `refused`, `server-error`…, or
 * `unreadable` for a 2xx without the declared fields), `status` the service's HTTP status when
 * it answered, `cause` the connector's fixed word (`not-permitted`, `dns`, `unreadable-answer`…).
 */
export interface PluginCallFailureDetails {
  reason: 'account-check' | 'call'
  kind: SendFailureKind | 'unreadable'
  status?: number
  cause: string
}

/** Reads refused for the member's share of the pace, counted per member and hour (`hour`: `YYYY-MM-DDTHH`, UTC). */
export interface PluginPacedCount {
  userId: string
  hour: string
  count: number
}

/** One line of `GET /plugins/:id/access-log`. */
export interface PluginAccessLogEntry {
  at: string
  userId: string
  actorKind: 'human' | 'ai'
  call: string
  /** `input`: the plain id inputs. `returned`: the ids of the entries handed on (never a search word); `more`: how many past the limit. */
  refs: { input: Record<string, string>; returned: string[]; more: number }
  /** `ok`, a failure's class, or `stopped` (stopped after a first attempt went out). */
  status: string
  dropped: number
  conversationId: string | null
  runId: string | null
}

/**
 * A business plugin's package the member's app keeps (plan C2, plugins.md
 * "Handing packages to the app"): listed in the agent policy
 * (`GET /me/agent-policy` → `plugins`) for every member of a company that
 * turned the plugin on. `current` is the version the company chose; `pinned`
 * an older one some work is still pinned to (stored by C5). A plugin turned
 * off, or a version the operator stopped, is not listed: the app removes it.
 */
export interface DistributedPlugin {
  id: string
  version: string
  /** Fingerprint v2 (shared/core/plugin-fingerprint.ts): what the app checks the files against. */
  fingerprint: string
  use: 'current' | 'pinned'
}

/**
 * `GET …/me/plugin-steps/meetings/:recordId` (and its `/start`): a read meeting's まとまり should have moved to its step and did
 * not. `started` (`/start` only): this press moved it — never said of what another press or PC began.
 */
export interface PluginStepAfterMeeting { notStarted: boolean; started?: boolean }

/**
 * A business plugin's step as it applies to a record (plan C5,
 * plugin-steps.md): the step's ceiling — its `tools` and `connector_roles`,
 * never more whichever procedure runs.
 */
export interface PluginStepView {
  pluginId: string
  step: string
  label: string
  start: PluginStepStart
  /** The plugin procedure's file in the package (`steps/<name>.md`), of the version the work runs. */
  procedure: string
  tools: string[]
  connectorRoles: string[]
  /** What a run with no person there may do to records (`<type>.<action>`; types it may make). Absent: the step does not say, or an older server. */
  actions?: string[]
  creates?: string[]
  /** The plugin's 業務の関数 the step's AI may ask. Absent: none, or an older server. */
  computes?: string[]
  programs?: string[]
  /**
   * The step's deliverable folder (plugin-steps.md "The deliverable folder"): whatever runs the
   * step writes files only under `<department>/.personal/<this>/`. Absent from an older server.
   */
  deliverableFolder?: string
}

/** GET …/me/plugin-steps/records/:recordId: a step at the record's state, with the work's pin (null before its first run). */
export interface PluginStepOnRecord extends PluginStepView {
  pin: PluginStepProcedurePin | null
}

/**
 * On GET …/me/plugin-steps/records/:recordId (a deal or a やること): where an automatic run of a
 * person's step prepared something — its やること — so the card offers 「続きをする」 (the person's
 * consultation of that step and record). null when there is none.
 */
export interface PluginStepContinuationView {
  recordId: string
  pluginId: string
  step: string
  label: string
  taskId: string
}

/** GET …/me/plugin-step-turns: one record waiting at a `start: ai_turn` step (the member's 「AI の番」). */
export interface PluginStepTurn extends PluginStepView {
  recordId: string
  /** The record's version now. */
  version: number
  /**
   * A `start: person` step the company starts by itself (「自動で始める」, plugin-steps.md "Starting by
   * itself"): `start` stays `person`, so an app that does not know this leaves the turn alone.
   */
  auto?: true
  /**
   * The member's own press put the record at this step (the ledger row that brought it to its state is their own action:
   * ACB's screen, or a plugin screen whose writes need a press — `PRESS_NEEDS_UI_APP`). The app starts it without waiting
   * for the pass cap of automatic turns (it still counts toward it). Added later: absent from an older server, ignored
   * by an older app.
   */
  pressed?: true
  /**
   * The step's run waited for a person and goes on from there now: which wait (an opaque id). A new turn of a record nobody
   * changed, so what the app remembers of the turn before it (tried, taken, handed over) does not hold it. Added later:
   * absent from an older server, ignored by an older app (which cannot claim such a run).
   */
  goesOnFrom?: string
}

/**
 * POST …/me/plugin-steps/results: what the end of work on a site did to the step's record (`on_result`). `action` is named as
 * the person reads it; `moved: false`: it did not go through, and the person presses that action on the record. The answer is `{ move: PluginStepResultMove | null, notEnded?: true }`;
 * `notEnded`: the work has not ended for this server yet, tell it again after its end.
 */
export interface PluginStepResultMove { record: string; action: string; state: string | null; moved: boolean }

/**
 * POST …/me/plugin-steps/records/:recordId/:pluginId/:step/start (a
 * `start: person` step): the work's pinned procedure and the step's ceiling.
 */
export interface PluginStepStartView extends PluginStepView {
  recordId: string
  version: number
  pin: PluginStepProcedurePin
}

/** GET / PUT …/plugins/:pluginId/step-skills (owner/admin): the company's Skill per overridable step. */
export interface PluginStepSkillsView {
  steps: Array<{
    step: string; label: string; overridable: boolean; skill: string | null
    /** How the step is declared to start, and the company's choice for a `start: person` one (false = the button). */
    start?: PluginStepStart
    autoStart?: boolean
    /** The deliverable folder in force, and the company's own choice (null = from the step's label). */
    deliverableFolder?: string
    deliverableFolderChosen?: string | null
  }>
}

/**
 * GET …/plugins/:pluginId/roles (owner/admin; plan C3, plugin-roles.md): the
 * business plugin's declared roles with the company's assignment, the
 * まとまり overrides and the history (member ids only).
 */
export interface PluginRolesView {
  pluginId: string
  label: string
  roles: Array<{ name: string; label: string; description: string | null; userIds: string[] }>
  /** A まとまり's own holders; `title` only when the viewer may read that record. */
  overrides: Array<{ role: string; bundleId: string; title: string | null; userIds: string[] }>
  history: Array<{ role: string; bundleId: string | null; action: 'assign' | 'override' | 'clear-override'; userIds: string[]; at: string; by: string }>
}

/** One choice of 「見られる人」: the whole company (id ''), a department, a group or a person. */
export interface PluginAudienceSubject {
  type: 'everyone' | 'department' | 'group' | 'user'
  id: string
}

/** GET / PUT …/plugins/:pluginId/audience (owner/admin): who sees a business plugin's records. */
export interface PluginAudienceView {
  /** False until someone chooses: the records' folder alone decides. */
  chosen: boolean
  /** Goes back in the PUT: 0 until chosen. */
  revision: number
  /** Empty although chosen: what it named is gone, owners and admins alone see them. */
  subjects: PluginAudienceSubject[]
  /** The records it decides that the asker may read: the plugin's, and what was made from them. */
  records: number
  /** People it names who still do not see the records, as they cannot read these folders. Never owners or admins. */
  cannotReadFolder: Array<{ userId: string; folders: string[] }>
}

/** GET / PUT …/plugins/:pluginId/users (owner/admin): whose screens a business plugin's things are put on (never who may see them). */
export interface PluginUsersView {
  /** False: the same people as who sees its records. */
  chosen: boolean
  /** Goes back in the PUT ({ subjects: PluginAudienceSubject[] | null, revision }; null = the same people again). */
  revision: number
  subjects: PluginAudienceSubject[]
  /** They use it whoever is chosen: they hold one of its roles. */
  byRole: string[]
  /** People named or holding a role who still do not use it, as they are not among who sees its records. */
  cannotSee: string[]
}

/** GET …/me/plugin-use (any member; an older server has none = every plugin is used). */
export interface MyPluginUse {
  /** The business plugins that are not on the member's screens (an id nobody knows here changes nothing). */
  notUsed: string[]
}

/** POST …/plugins/:pluginId/audience/preview { subjects }: what saving it would do. */
export interface PluginAudiencePreview {
  records: number
  /** Who would see records they do not see now, and how many records someone would newly see. */
  gained: { userIds: string[]; records: number }
  cannotReadFolder: PluginAudienceView['cannotReadFolder']
}

/** GET …/plugins/:pluginId/package/:version (any member, a listed version only): the package's files. */
export interface PluginPackageDownload {
  id: string
  version: string
  fingerprint: string
  /** Every file of the package (`signature.yaml` too; it is not part of the fingerprint), bytes as base64. */
  files: Array<{ path: string; base64: string }>
}

/**
 * GET / PUT …/plugins/:pluginId/money-batches (owner/admin): 「見込みの金額はまとめて承認」 — per money field of a business
 * plugin, the threshold (whole yen) under which its changes are approved together, and the window of one card. A field
 * with `setting: null` is approved one by one (the default). Rules: shared/core/money-batch.ts.
 */
export interface PluginMoneyBatchesView {
  pluginId: string
  fields: Array<{
    field: string
    /** The field's label in the plugin's type (「金額」). */
    label: string
    /** The record type's label (「案件」). */
    typeLabel: string
    setting: { thresholdYen: number; window: 'day' | 'week' } | null
    updatedAt: string | null
    updatedBy: string | null
  }>
}

/**
 * A business plugin's step started by a time (`when:`) and who runs it (`GET /plugins/:id/step-jobs`, owner / admin): the
 * responsible person or null (nobody chosen: it never runs), and its job's state. The state says nothing of whether the
 * person accepted it (that is on 「自動の仕事」).
 */
export interface StepJobView {
  step: string
  label: string
  responsible: string | null
  jobId: string | null
  state: JobState | null
  /**
   * Who the choice starts with: the people the step's `runs_as` names who could be chosen (members who see its records), in
   * its order; [] when the step names none or nobody fits. A hint only — nothing is chosen until the admin presses.
   */
  suggested: string[]
  /** Who may be chosen now: the members who see the plugin's records (whom the server accepts). The picker lists only these. */
  choosable: string[]
}
export interface PluginStepJobsView { steps: StepJobView[] }

/**
 * Who can open a company spreadsheet, as the admin is shown it before choosing it for a plugin's sheet (server
 * services/sheet-copies.ts): company — only people of the company (and approved groups); new-group — groups not chosen
 * yet (`groups` lists them: choosing it approves them); link — anyone with the link; outside — someone outside the
 * company; unknown — it could not be told (a shared drive's group whose members are not known, or no answer).
 */
export type SheetAudienceVerdict = 'company' | 'new-group' | 'link' | 'outside' | 'unknown'

/** One place a plugin's sheet was (or is) copied into, for the admin. Never a value, a record or a file's name. */
export interface SheetDestinationView {
  id: string
  /** Opens the file at ACB's tab. */
  link: string
  approvedBy: string
  approvedAt: string
  /** The groups the admin saw who can open the file. */
  groups: string[]
  endedAt: string | null
  /** Why it ended (a code: `admin`, `audience-outside`, `tab-changed` …), null while approved. */
  endReason: string | null
  /** Records whose rows must be emptied (gone, or no longer read by everyone), at most `SHEET_LEFT_COUNTED`. */
  toEmpty: number
  /** Of those, the ones the last try did not empty, and why (a code: `keeper-gone`, `tab-changed`, `failed` …). */
  notEmptied: number
  notEmptiedReason: string | null
  /** Whether it also takes the records only the business's viewers read; null = never chosen (they are not copied). */
  viewers: SheetViewersView | null
}

export interface SheetViewersView {
  allowed: boolean
  /** The admin, or `acb` when ACB took the choice back. */
  by: string
  at: string
  /** Why ACB took it back (`company-wide`), else null. */
  reason: string | null
  /** Why the last look at who can open the file did not tell (a code: `keeper-gone`, `audience-unknown`, `over-cap`, `unreadable`), else null. */
  unseen: string | null
  /**
   * The records there already when it was chosen, copied a batch at a time: how many of them, how many are in the sheet, how many
   * could not go in by themselves (a value too long, two rows of it already), and
   * why the last batch was not copied (a code, as `unseen`), null while it goes on. Null when all are in, or none is wanted.
   */
  fill: { total: number; done: number; refused: number; stopped: string | null } | null
}

/** Who can open a file now, as the admin's own account reads it. */
export interface SheetOpenersView {
  verdict: SheetAudienceVerdict
  /** Groups let in: who is in one cannot be told. */
  groups: string[]
  /** The persons let in (addresses). */
  people: string[]
  /** The whole company is let in: records only some read are never copied there. */
  companyWide: boolean
}

/** The most records counted in `toEmpty` (more reads as "this many or more"). */
export const SHEET_LEFT_COUNTED = 2000

export interface PluginSheetsView {
  pluginId: string
  sheets: Array<{
    /** The declaration's name. */
    name: string
    /** Its label (「係数表」). */
    label: string
    /** The record type's label (「案件」); '' when the plugin no longer declares the sheet. */
    typeLabel: string
    /** The plugin declares it now (else only its places are shown: to stop and to empty, not to choose). */
    declared: boolean
    /** The headings ACB's tab gets (the number, the name, then each field's label); [] when not declared. */
    headings: string[]
    /** The company chose who sees the business's records (見られる人): only then can they be let into a sheet. */
    viewersChosen: boolean
    /** The approved destination, or null. */
    current: SheetDestinationView | null
    /** Ended destinations whose tab still holds rows to empty. */
    left: SheetDestinationView[]
  }>
}
