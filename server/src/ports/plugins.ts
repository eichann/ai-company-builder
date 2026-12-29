/**
 * Connector plugins (milestone 3, `.claude/rules/plugins.md`).
 *
 * Two kinds of storage, two ports:
 * - the **shelf** (`PluginShelfSource`): the packages the operator put in
 *   `PLUGINS_DIR`, shared by every company and read only; it holds no
 *   company's data;
 * - each company's **install, mapping versions and history**
 *   (`PluginRepository`), reached only through the company handle
 *   (ports/company-data.ts): no method takes a company, every statement is
 *   limited to the handle's company.
 */
import type { AudienceSubjectRef } from './records'
import type { PluginWriteState } from '../../shared/core/send-outcome'

/** One package folder as found on the shelf (the files' text; nothing parsed yet). */
export interface PluginPackageFiles {
  /** The folder's name (`<id>@<version>`). */
  dir: string
  manifest: string
  /** Type name → the text of `types/<name>.md`. */
  types: Record<string, string>
  mapping: string | null
  /** Contract 2: `steps/<file>.md` → its text (empty otherwise). */
  steps: Record<string, string>
  /** Contract 2: the paths of the files under `ui/` (their bytes count in `fingerprintV2`). */
  ui: string[]
  /** Contract 2: `functions/<file>.js` → its text, the 業務の関数 (absent or empty: none). */
  functions?: Record<string, string>
  /** `programs/<file>.js` → its text: run on a member's PC, never by the server. */
  programs?: Record<string, string>
  /** Contract 2: the text of the `ui/` pages (what `documents` fills is among them). */
  pages?: Record<string, string>
  /** The signature slot (`signature.yaml`) as written, or null. Not verified. */
  signature: string | null
  /** v1: sha256 over every file of the package (names and contents), hex — the fingerprint of a contract-1 package. */
  fingerprint: string
  /** v2 (`shared/core/plugin-fingerprint.ts`): the fingerprint of a contract-2 package. */
  fingerprintV2: string
}

export interface PluginShelfScan {
  packages: PluginPackageFiles[]
  /** Folders that could not be read as a package: the folder name and why (never file contents). */
  problems: Array<{ dir: string; reason: string }>
}

export interface PluginShelfSource {
  /** Read every package folder (startup). */
  scan(): Promise<PluginShelfScan>
  /**
   * The server-wide stop list (`<PLUGINS_DIR>/stopped`: `id` or `id@version` per
   * line), read on every call. `*` = every package (also when the file exists
   * but cannot be read).
   */
  stopped(): Promise<string[]>
  /**
   * One package folder's files, read again with the same rules as `scan`
   * (plan C2: what the app is handed), with the v2 fingerprint of what was
   * read. Null when the folder is gone or no longer passes those rules.
   */
  files(dir: string): Promise<{ files: Array<{ path: string; bytes: Uint8Array }>; fingerprintV2: string } | null>
}

export interface PluginInstallRow {
  pluginId: string
  version: string
  /** The package's fingerprint when an owner/admin chose this version: a changed package is not used. */
  fingerprint: string
  /** The key broker's service the plugin talks to. */
  service: string
  /** The connection (a new id when the outside account changes; a key rotation keeps it). */
  connectionId: string
  /** The outside account (as the wire names it: `ConnectorWire.accountOf`), set by the connector's first call; null until then. */
  accountId: string | null
  enabled: boolean
  /** When first turned on; from then on the relay never writes to `service` for this company. */
  managedSince: string | null
  /** The key broker's company key the connector uses (never its value). */
  keyId: string | null
  /** The mapping version in force. */
  mappingVersion: number
  updatedAt: string
  updatedBy: string
}

/**
 * What a change of an install was decided on: the row's version, package, key, switch and connection
 * as read before the change's awaits (`changeInstall` writes only while they still hold).
 */
export type PluginInstallSeen = Pick<PluginInstallRow, 'version' | 'fingerprint' | 'keyId' | 'enabled' | 'connectionId'>

/** The fields an install (version, package, key) or a switch (on, with the managed connection's start) writes. */
export interface PluginInstallChange {
  version?: string
  fingerprint?: string
  keyId?: string | null
  enabled?: boolean
  /** Turning a connector on: the managed connection starts now, unless it started before (never cleared). */
  managed?: true
}

export interface PluginMappingRow {
  pluginId: string
  version: number
  /** The mapping as YAML (the strict subset of shared/core/yaml-lite.ts). */
  text: string
  createdAt: string
  createdBy: string
}

export interface PluginHistoryRow {
  id: string
  pluginId: string
  /** install / version / key / enable / disable / mapping / restore */
  action: string
  at: string
  by: string
  /** JSON without any secret. */
  change: string
}

export interface ExternalLinkRow {
  pluginId: string
  connectionId: string
  accountId: string
  object: string
  externalId: string
  recordId: string
  externalUpdatedAt: string | null
  seenAt: string
}

/** How far an object's outside changes have been read (`plugin_read_marks`). */
export interface PluginReadMarkRow {
  pluginId: string
  connectionId: string
  accountId: string
  object: string
  /** The outside system's own time of the newest change read; null: it had none. */
  through: string | null
  /** When the read that got there started, by ACB's clock. */
  readAt: string
  /** Outside ids of what was read but could not be made a record for now, oldest first. */
  leftOut: string[]
}

export interface PluginPolicyAckRow {
  pluginId: string
  field: string
  /** The outside property the field writes; an ack for another property does not count. */
  property: string
  acknowledgedBy: string
  acknowledgedAt: string
}

/** A company's batch setting of one money field (plugin_money_batches); kept values, read through `parseMoneyBatchSetting`. */
export interface PluginMoneyBatchRow {
  pluginId: string
  field: string
  /** The record type the field was on when set (a setting counts only while the field is still on it). */
  recordType: string
  thresholdYen: number
  window: string
  updatedBy: string
  updatedAt: string
}

/** The stored words, read only by send-outcome.ts `storedWriteOutcome` (what they say happened). */
export type PluginOperationState = PluginWriteState

/** 操作の控え: one write of a typed operation, recorded before it is sent. */
export interface PluginOperationRow {
  id: string
  pluginId: string
  /** The declaration's operation (`update_deal`), or `undo`. */
  operation: string
  pluginVersion: string
  fingerprint: string
  mappingVersion: number
  connectionId: string
  accountId: string
  object: string
  /** The outside object written; for a create, the object it made — null until its id is known. */
  externalId: string | null
  /**
   * The record written (update) or the one a create is attached to; for a
   * create of a record (create_deal), null until the record exists.
   */
  recordId: string | null
  actorId: string
  actorKind: 'human' | 'ai'
  actorSource: string | null
  conversationId: string | null
  /** The AI's execution run (S10b) the operation was made in; null otherwise (absent on rows built before). */
  runId?: string | null
  /** The approval request this operation was started for (absent or null: none, or a row from before). */
  approvalId?: string | null
  state: PluginOperationState
  /** JSON: the ACB fields and values asked for. */
  fields: string
  /** JSON: outside property → raw value sent. */
  written: string
  /** JSON: outside property → raw value read just before (what an undo writes back). */
  previous: string
  /** A fixed word (failed / unknown), never an outside body. */
  reason: string | null
  /** For an undo: the operation it compensates. */
  undoOf: string | null
  /** The undo that compensated this one. */
  undoneBy: string | null
  /** The record's version the operation's ledger entry made. */
  recordVersion: number | null
  createdAt: string
  updatedAt: string
  /** A create whose answer was lost and that a person made again (「もう一度作る」): the new operation. */
  replacedBy: string | null
  /** The person who approved it (milestone 4, `executeApproved`); null for a direct run. */
  approvedBy: string | null
}

/** One subject of a connection's relay read scope: a department (members who can read its folder) or a member. */
export interface PluginReadScopeEntry {
  type: 'department' | 'user'
  id: string
}

/** One read of a contract-3 call (`plugin_access_log`): who, what, which ids, how it went. Never an answer, a search word or a key. */
export interface PluginAccessLogRow {
  id: string
  pluginId: string
  call: string
  userId: string
  actorKind: 'human' | 'ai'
  conversationId: string | null
  runId: string | null
  /** JSON `{ input, returned, more }`: the call's plain id inputs, the ids of the entries handed on, how many past the limit. */
  refs: string
  /** `ok`, the failure's class, or `stopped` (stopped after a first attempt went out). */
  status: string
  /** Answer fields nobody declared, dropped. */
  dropped: number
  at: string
}

/** A plugin's audience: the one its records point at, and how often it was saved (two people saving at once). */
export interface PluginAudienceRow {
  audienceId: string
  revision: number
  /** The plugin's record types, kept so that the choice holds while its package is off the shelf. */
  types: string[]
}

/** Who uses a plugin, as chosen. */
export interface PluginUsersRow {
  subjects: AudienceSubjectRef[] | null
  revision: number
}

export interface PluginRepository {
  addAccessLog(row: PluginAccessLogRow): void
  /** Newest first; `before`: only rows after that one in this order. */
  accessLog(pluginId: string, limit: number, before: { at: string; id: string } | null): PluginAccessLogRow[]
  /** Removes this company's rows older than `keepFrom` (retention); how many went. */
  pruneAccessLog(keepFrom: string): number
  /** One more paced refusal of `userId` in `hour` (`YYYY-MM-DDTHH`). */
  countPaced(pluginId: string, userId: string, hour: string): void
  /** The paced counts from `fromHour` on, newest first. */
  paced(pluginId: string, fromHour: string): Array<{ userId: string; hour: string; count: number }>
  prunePaced(beforeHour: string): void
  /** The key value (its stamp) the connector's service refused last and since when, or null once it was accepted. */
  keyRefusal(pluginId: string): { stamp: string; at: string } | null
  setKeyRefusal(pluginId: string, refused: { stamp: string; at: string } | null): void
  install(pluginId: string): PluginInstallRow | null
  installs(): PluginInstallRow[]
  /**
   * A first install: insert the row and add a history row (one transaction). False when the company
   * already has an install of the plugin (another owner / admin installed it first): nothing written.
   */
  addInstall(row: PluginInstallRow, history: PluginHistoryRow): boolean
  /**
   * Change only the fields an install or a switch owns (SERVERCORE-4): version, fingerprint, key,
   * on / off, and the start of a managed connection (`managed`: set once, never cleared). The account,
   * connection, mapping version and every other column stay what the row holds now. A compare-and-set
   * on `seen` — what the caller checked before its awaits —, with a history row, in one transaction;
   * false when the row no longer matches `seen` (or is gone): nothing written.
   */
  changeInstall(pluginId: string, seen: PluginInstallSeen, change: PluginInstallChange, at: string, by: string, history: PluginHistoryRow): boolean
  /**
   * Turn an install off, unconditionally (a stop always wins: it acts on the row as it is now, never on
   * something read earlier), with a history row. False when it was off already (or is gone): nothing written.
   */
  turnOff(pluginId: string, at: string, by: string, history: PluginHistoryRow): boolean
  /** A mapping version, with its text. */
  mapping(pluginId: string, version: number): PluginMappingRow | null
  /** Every version, newest first, without the text. */
  mappingVersions(pluginId: string): Array<Omit<PluginMappingRow, 'text'>>
  /**
   * Store the next mapping version and make it the one in force, with a
   * history row (one transaction). Needs the install row.
   */
  addMapping(row: PluginMappingRow, history: PluginHistoryRow): void
  /** Latest first. */
  history(pluginId: string, limit: number): PluginHistoryRow[]
  addHistory(row: PluginHistoryRow): void

  /**
   * Bind the connection to the outside account the connector saw, only while
   * it has none (compare-and-set); false = another value is already there.
   */
  bindAccount(pluginId: string, connectionId: string, accountId: string, history: PluginHistoryRow): boolean
  /**
   * A new connection (the outside account changed): new id, no account yet. Links of the old one
   * stay with it; the read scope is carried over (the same people, decided by an owner / admin).
   */
  renewConnection(pluginId: string, connectionId: string, at: string, by: string, history: PluginHistoryRow): void

  /** The record of an outside object of this connection and account. */
  link(connectionId: string, accountId: string, object: string, externalId: string): ExternalLinkRow | null
  /** The outside object a record stands for. */
  linkOfRecord(recordId: string): ExternalLinkRow | null
  /**
   * Records imported through a connection that is no longer the plugin's
   * current one (「新しいつなぎ先として始める」 started another) and not
   * linked through the current one: kept, never deleted, but no longer used.
   */
  oldConnectionRecordIds(): string[]
  /** Every record the plugin brought in or made, through any connection of it, earlier ones too. */
  linkedRecordIds(pluginId: string): string[]
  saveLink(row: ExternalLinkRow): void
  /** Whether the plugin brought anything in through this connection and account. */
  hasLinks(pluginId: string, connectionId: string, accountId: string): boolean
  /** How far each object of this connection and account has been read. */
  readMarks(pluginId: string, connectionId: string, accountId: string): PluginReadMarkRow[]
  saveReadMark(row: PluginReadMarkRow): void

  /** The audience the company chose for the plugin's records (plugins.md "Who sees its records"); null = none chosen yet. */
  audience(pluginId: string): PluginAudienceRow | null
  /** The plugin that has chosen an audience and last had this record type; null = none. */
  audienceTypeOwner(type: string): string | null
  /** Set it (the caller's transaction): the audience is chosen once; later only who it names and `revision` change. */
  saveAudience(pluginId: string, row: PluginAudienceRow, at: string, by: string): void

  /** Who uses the plugin (plugins.md "Who uses it"); `subjects` null = as who sees its records, null = never set. */
  users(pluginId: string): PluginUsersRow | null
  saveUsers(pluginId: string, row: PluginUsersRow, at: string, by: string): void

  /** Who may read the outside system through the relay, for this connection (none = closed). */
  readScope(pluginId: string, connectionId: string): PluginReadScopeEntry[]
  /** Replace the connection's read scope and add a history row (one transaction). */
  setReadScope(pluginId: string, connectionId: string, entries: PluginReadScopeEntry[], at: string, by: string, history: PluginHistoryRow): void
  policyAcks(pluginId: string): PluginPolicyAckRow[]
  /** Record acknowledgements (replacing a field's earlier one) and a history row (one transaction). */
  addPolicyAcks(rows: PluginPolicyAckRow[], history: PluginHistoryRow): void
  /** The batch settings of the plugin's money fields (「見込みの金額はまとめて承認」). */
  moneyBatches(pluginId: string): PluginMoneyBatchRow[]
  /** Set (`row`) or clear (null) one field's batch setting and add a history row (one transaction). */
  saveMoneyBatch(pluginId: string, field: string, row: PluginMoneyBatchRow | null, history: PluginHistoryRow): void
  insertOperation(row: PluginOperationRow): void
  /**
   * The same for an update of an outside object, only while no other is open on it (one at a time, kept by the
   * database): false when another is, nothing written. It stays open until `updateOperation` moves it to `applied`,
   * `observed` or `failed`, or `releaseOperation`.
   */
  insertOpenOperation(row: PluginOperationRow): boolean
  /**
   * Start the operation an approval sends (`row.approvalId` set), in one transaction: when a row of the same approval
   * already started and is not `failed` (definitely not taken by the outside), nothing is written and that row is
   * answered (`existing`) — an approval sends at most once, also after a crash or a failed settle. `open`: as
   * `insertOpenOperation` (an update), `existing` null and `started` false when another write is open on the object.
   */
  startApprovedOperation(row: PluginOperationRow & { approvalId: string }, open: boolean): { started: true } | { started: false; existing: PluginOperationRow | null }
  /** The operation an approval started and the outside did not definitely refuse (not `failed`), or null. */
  startedOperationOf(approvalId: string): PluginOperationRow | null
  /** The update still open on an outside object, if any. */
  openOperation(connectionId: string, object: string, externalId: string): PluginOperationRow | null
  /** What is known of it stays as it is, but it no longer holds up the next write to that object. */
  releaseOperation(id: string): void
  /**
   * Move an operation on (only its state, reason, record version, undone_by,
   * replaced_by change; a create's outside id and record are set once, from null).
   */
  updateOperation(id: string, changes: Partial<Pick<PluginOperationRow, 'state' | 'reason' | 'recordVersion' | 'undoneBy' | 'replacedBy' | 'externalId' | 'recordId'>>, at: string): void
  operation(id: string): PluginOperationRow | null
  /**
   * Read only: the operations of one plugin on one record, newest first, at most `limit` — narrowed to that plugin and
   * that record before they are counted (another plugin's on the same record never take a place).
   */
  operationsOn(pluginId: string, recordId: string, limit: number): PluginOperationRow[]
}
