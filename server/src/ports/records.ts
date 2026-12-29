/**
 * The company map of the light ontology (stage 4-2, `.claude/rules/records.md`):
 * the feature switch, type definitions (every version), the record index,
 * links, server-sourced state, and the indexer's bookkeeping. Reached only
 * through a company handle (ports/company-data.ts): no method takes a
 * company, and every statement is limited to the handle's company.
 */

import type { ResolvedWhoSubject } from '../../shared/core/who-subjects'
import type { TypeDefinition } from '../../shared/core/record-types'
import type { LedgerEventRow } from '../../shared/core/jobs'
import type { LedgerEntry } from '../../shared/core/record-ledger'

/** A repository the index reads: the company repository, or one private folder's (by scope id). */
export type RecordRepoKey = 'company' | `scope:${string}`

export interface RecordSettingsRow {
  enabled: boolean
  updatedAt: string | null
  updatedBy: string | null
}

export interface RecordTypeRow {
  name: string
  version: number
  /** JSON of shared/core TypeDefinition. */
  definition: string
  source: 'file' | 'core' | 'plugin'
  commitSha: string | null
  createdAt: string
  /** The business plugin storing it (its roles are what the type's `audience` role subjects name); absent = none. */
  pluginId?: string | null
}

export interface RecordRow {
  id: string
  type: string
  typeVersion: number | null
  /** The private folder (scope id) holding the file; null = company repository or server only. */
  scopeId: string | null
  /** Company path of the record's file; null = the record lives on the server only. */
  path: string | null
  /** Server-only record: the folder whose readers may see it (null = everyone in the company). */
  folder: string | null
  /**
   * Owner-only record (「持ち主だけ」, records.md "Owner-only records"): the one member who
   * may see it — nobody else, owners and admins included. null = visibility by `folder`.
   * Written on insert and by `setPlace` only (an upsert of an existing row keeps it).
   */
  personalOwner: string | null
  /**
   * Members-only record (「この人たちだけ」, records.md "Members-only records"): the members who
   * may see it — nobody else, owners and admins included (an empty list: nobody). null = not
   * members-only. `upsert` marks a new row members-only (an existing row keeps its place; a list
   * asked for an existing row that is not members-only throws) and the caller lists its readers
   * with `addMembers` in the same transaction; `setPlace` ends it. Never set together with `personalOwner`.
   */
  members: readonly string[] | null
  /**
   * The groups and departments on a members-only list (records.md "Members-only records"), with
   * who is in each now (read with the row, never stored). Absent or empty = people only. Only a
   * members-only row has any; added with `addMemberSets`.
   */
  memberSets?: readonly RecordMemberSet[]
  /**
   * The audience (範囲, records.md "Audiences"): one more condition on who reads it, whatever its place
   * says; null = none. Written on insert and by `giveAudience` only (an upsert of an existing row keeps it, and
   * one asking for another audience throws).
   */
  audience: RecordAudience | null
  /**
   * The type's own audience as read now (`RecordAccessRow.typeAudience`): read with the row, never written (an upsert
   * ignores it; what decides it is the type and the record's fields).
   */
  typeAudience: readonly ResolvedWhoSubject[] | null
  title: string
  summary: string
  createdAt: string
  updatedAt: string
  removedAt: string | null
}

export interface RecordStateRow {
  recordId: string
  state: string | null
  /** JSON object of server-sourced field values. */
  fields: string
  version: number
  updatedAt: string
}

export interface RecordLinkRow {
  sourceId: string
  name: string
  position: number
  targetId: string | null
  targetPath: string | null
  /**
   * Who made a file link (the member; their AI counts as them), kept so a link into a
   * `.personal/` folder is shown to that member alone (records.md "Links into .personal/").
   * Absent / null: not known (a record file's link, a link from before it was kept).
   */
  createdBy?: string | null
  /** A `drive:` link's facts as they were when it was linked (absent for every other link). */
  drive?: DriveLinkMeta | null
}

/**
 * What ACB kept of a Google Drive file when a member linked it (records.md "Drive and PC file links"): the revision it was at, its name as picked (shown to the linker only), the sha256
 * of the content ACB read then (null when ACB could not read it), its MIME type and when.
 */
export interface DriveLinkMeta {
  revisionId: string | null
  name: string
  sha256: string | null
  mimeType: string | null
  linkedAt: string
}

export interface RecordProblemRow {
  repo: RecordRepoKey
  path: string
  kind: string
  detail: string
  foundAt: string
}

/** SQL-level narrowing of a map query (the viewer's read access is applied by the service afterwards). */
export interface RecordCandidateFilter {
  types?: string[]
  states?: string[]
  /** Server field (validated name) → accepted values (JSON scalars). */
  fields?: Array<{ name: string; values: Array<string | number | boolean | null> }>
  /** Tags field (kind `tags`, validated name) → a tag the stored list must hold (already normalized). */
  contains?: Array<{ name: string; tag: string }>
  /** Matched against title and summary (substring, A–Z case-insensitive). */
  text?: string
  ids?: string[]
  /** Server field (validated name; date / datetime / number) → `gte` ≤ value < `lt` (compared as stored). */
  ranges?: Array<{ name: string; gte?: string | number; lt?: string | number }>
  /** Order by a server field (validated name), empty values last, then most recently changed. Default: most recently changed. */
  sort?: { field: string; order: 'asc' | 'desc' }
  /** In one of these (type, state) pairs, entered (a ledger entry into it from another state) at or after `since`. */
  finishedSince?: { since: string; finals: Array<{ type: string; state: string }> }
  /** Its state last changed at or after this instant (`record_state.updated_at`, compared as stored). */
  changedSince?: string
  /** An outgoing record link `name` holds `id`. */
  link?: { name: string; id: string }
  /**
   * Leave out owner-only records of anyone but this member (never readable to them: records.md "Owner-only
   * records"). Only narrows what the read check would refuse anyway; the caller still applies its reader.
   */
  notOwnerOnlyOfOthers?: string
}

/** `stateFields`: a record's state and some short fields (null when absent or not a string / number). */
export interface RecordStateFieldsRow {
  recordId: string
  state: string | null
  version: number
  updatedAt: string
  values: Record<string, string | number | null>
}

/** `turnEntries`: one ledger row, only what a turn needs. */
export interface RecordTurnEntryRow {
  recordId: string
  version: number
  action: string
  fromState: string | null
  toState: string | null
  actorId: string
  actorKind: LedgerEntry['actorKind']
  askedBy: string | null
  onBehalfOf: string | null
  at: string
  changes: Array<{ field: string; before: string | null; after: string | null }>
}

/** `newestEntries`: who wrote one ledger row. */
export interface RecordEntryActorRow {
  recordId: string
  actorId: string
  actorKind: LedgerEntry['actorKind']
  askedBy: string | null
  onBehalfOf: string | null
  runId: string | null
}

/** `arrivals`: the ledger row that brought a record to its state now — who wrote it and through which screen. */
export interface RecordArrivalRow {
  recordId: string
  version: number
  actorId: string
  actorKind: LedgerEntry['actorKind']
  /** The plugin screen it came through (the bridge), or null (the core's screens, an AI, a run, the server). */
  via: { plugin: string; version: string } | null
  /** An AI's row the member asked for (`LedgerEntry.askedBy`), else null. */
  askedBy: string | null
  /** The work on a site whose end moved it there (`LedgerEntry.siteRunId`), else null. */
  siteRunId: string | null
  /** When it was written (the server's clock). */
  at: string
}

/** The columns read access is decided from. */
export interface RecordAccessRow {
  id: string
  type: string
  scopeId: string | null
  path: string | null
  folder: string | null
  personalOwner: string | null
  /** Members-only (records.md "Members-only records"): the members who read it; null = not members-only. */
  members: readonly string[] | null
  /** …and the groups and departments on that list, with who is in each now (absent = none). */
  memberSets?: readonly RecordMemberSet[]
  /**
   * The audience ANDed onto all of the above (records.md "Audiences"); null = none. **Never optional**: a
   * caller that forgets it does not compile, since a row without it reads wider than it should.
   */
  audience: RecordAudience | null
  /**
   * The type's own audience (its definition's `audience`, records.md "Audiences"), resolved now: each `field` subject
   * with whom the record's field holds, each `role` with its plugin's holders. ANDed onto all of the above like
   * `audience`; null = the type declares none. **Never optional**, for the same reason.
   */
  typeAudience: readonly ResolvedWhoSubject[] | null
}

/**
 * A record's audience (範囲): a named set of people. The record holds the id alone; who is in it is read with
 * the row, so a change applies to every record in it at once. No subject at all (its group was deleted):
 * owners and admins alone.
 */
export interface RecordAudience {
  id: string
  subjects: readonly RecordAudienceSubject[]
}

/** A subject of the "who" vocabulary (shared/core/who-subjects.ts) an audience chosen by a company holds. */
export interface RecordAudienceSubject extends ResolvedWhoSubject {
  type: 'everyone' | 'department' | 'group' | 'user'
  /** '' for `everyone`. */
  id: string
  /** Who is in the group or department now; absent for the other two. */
  memberIds?: readonly string[]
}

/** One subject of an audience as it is stored. */
export type AudienceSubjectRef = Pick<RecordAudienceSubject, 'type' | 'id'>

/** A group or a department on a members-only list (records.md "Members-only records"). */
export interface RecordSetSubject {
  type: 'group' | 'department'
  id: string
}

/** …as read with the row: who is in it now (`memberIds`, never stored). */
export interface RecordMemberSet extends RecordSetSubject {
  memberIds: readonly string[]
}

/** The AI's credential for the company map (only the digest of its value). */
/** One thing the server handed a member's AI, by number: a record, a Drive file, or text from outside that names neither (`ref` ''). */
export interface Handed {
  kind: 'record' | 'file' | 'unnamed'
  ref: string
  /** `listed`: a row of a list; `opened`: its own text. */
  how: 'opened' | 'listed'
}

export interface RecordAiTokenRow {
  id: string
  userId: string
  tokenHash: string
  scope: 'read' | 'act'
  agent: string
  conversationId: string
  createdAt: string
  expiresAt: string
  revokedAt: string | null
  /** The execution run the token is bound to and its claim generation (S10b); absent / null for a consultation's token. */
  runId?: string | null
  runGeneration?: number | null
  /**
   * The member's app asked for it for a turn the member started with their own message (records.md "The AI
   * at the member's request"); never with a run. Absent / false for every other token.
   */
  memberTurn?: boolean
}

/** The first time a turn's holder (or their delegate) opened a record in the app. */
export interface RecordTurnOpenRow {
  recordId: string
  /** The ledger version that began the turn. */
  turnVersion: number
  holderId: string
  openedBy: string
  openedAt: string
}

/** One calendar event as the minutes' discovery knows it (`meeting_events`). */
export interface MeetingEventRow {
  eventKey: string
  recordId: string | null
  /** Someone's calendar marks it private: never recorded. */
  private: boolean
  /** Looks that found no minutes yet, and when to look again. */
  tries: number
  nextAt: string | null
}

export interface RecordRepository {
  settings(): RecordSettingsRow
  setEnabled(enabled: boolean, by: string, at: string): void
  /** The company's minutes folder (milestone 4, minutes.md): a department folder, or null when not chosen. */
  minutesFolder(): string | null
  setMinutesFolder(folder: string | null, by: string, at: string): void
  /** Which meetings the intake reads (minutes.md "Which meetings"): the stored value, null = the default. */
  meetingIntake(): string | null
  setMeetingIntake(value: string, by: string, at: string): void
  /** Days 「どのまとまりの会議ですか？」 asks after a meeting is read (minutes.md): the stored value, null = the default. */
  meetingBundleDays(): number | null
  setMeetingBundleDays(days: number, by: string, at: string): void

  /** Every stored version of every type, oldest first per name. */
  typeVersions(): RecordTypeRow[]
  /** How many live (not removed) records of each type this company has — counts only, for the operator's read-only tools (`cli/interface-usage.ts`). */
  typeCounts(): Array<{ type: string; count: number }>
  insertTypeVersion(row: RecordTypeRow): void
  /** Keep a core definition as its version's row (source `core`); a number already taken is left as it is. */
  keepCoreType(def: TypeDefinition, at: string): void

  find(id: string): RecordRow | null
  /** The live (not removed) record whose file is at `path`. */
  findByPath(path: string): RecordRow | null
  /** Live records whose file is in one repository (`scopeId` null = the company repository). */
  fileRecordsIn(scopeId: string | null): RecordRow[]
  upsert(row: RecordRow): void
  markRemoved(id: string, at: string): void
  /**
   * Who may see a server-only record: an owner-only or members-only record shared to a folder
   * (records.md "Owner-only records", "Members-only records"). Ends members-only (its list is dropped).
   * An audience (records.md "Audiences") is kept.
   */
  setPlace(id: string, place: { folder: string | null; personalOwner: string | null }, at: string): void
  /**
   * Give a record that has no audience one; another than its own throws (never dropped or swapped). Its place is
   * kept. `at` null: nothing happened to the record itself (a setting reached it), so when it last changed is kept.
   */
  giveAudience(id: string, audienceId: string, at: string | null): void
  /** An audience of the company with who is in it now; null when there is none of that id. */
  audience(id: string): RecordAudience | null
  /** A new audience of these people (its id is the caller's, unused). */
  createAudience(id: string, subjects: readonly AudienceSubjectRef[], at: string, by: string): void
  /** Replace who an audience names (kept rows keep added_at / added_by): every record in it follows at once. */
  setAudienceSubjects(id: string, subjects: readonly AudienceSubjectRef[], at: string, by: string): void
  /** These subjects with who is in them now — what an audience of them would be, before it is saved. */
  resolveAudience(id: string, subjects: readonly AudienceSubjectRef[]): RecordAudience
  /**
   * Add readers to a members-only record (「招待する」, records.md "Members-only records"); a member
   * already listed is kept as is. Returns the ids newly added. Throws for a record that is not
   * members-only (call it inside the transaction that wrote the record or its version).
   */
  addMembers(id: string, userIds: readonly string[], by: string, at: string): string[]
  /**
   * Add groups / departments to a members-only record's list (each of this company: the database
   * refuses another's). Returns those newly added; throws for a record that is not members-only.
   */
  addMemberSets(id: string, sets: readonly RecordSetSubject[], by: string, at: string): RecordSetSubject[]
  /**
   * Take people, groups and departments off a members-only record's list (「見る人を減らす」).
   * Returns what was on it and is now gone; throws for a record that is not members-only.
   */
  removeMembers(id: string, userIds: readonly string[], sets: readonly RecordSetSubject[]): { users: string[]; sets: RecordSetSubject[] }
  /** A member left the company: they are on no members-only record's list any more (re-joining starts from nothing). */
  forgetMember(userId: string): void
  /**
   * A member's choices per recurring series (digest → `auto` 読む / `off` 読まない; a series not in it
   * has none: their setting decides). minutes.md "Meetings for their attendees".
   */
  meetingSeriesChoices(userId: string): Map<string, 'auto' | 'off'>
  /** Set one series' choice (null = none); 読む and 読まない are never both kept. */
  setMeetingSeriesChoice(userId: string, seriesKey: string, choice: 'auto' | 'off' | null, at: string): void
  /** A member's 「届いた議事録を AI が自動で読む」 row, or null (never chose and joined after the setting was made). */
  meetingAutoRead(userId: string): { mode: string; chosen: boolean; updatedAt: string } | null
  setMeetingAutoRead(userId: string, mode: 'outside' | 'all' | 'off', at: string): void
  /** What discovery knows of one calendar event (minutes.md): its record, a private mark, the back-off. */
  meetingEvent(eventKey: string): MeetingEventRow | null
  setMeetingEvent(eventKey: string, change: Partial<Omit<MeetingEventRow, 'eventKey'>>, at: string): void
  /** Was the member put on the record's list by `by` (a member's id for 「招待する」, a service's for its own)? */
  listedBy(id: string, userId: string, by: string): boolean
  /** Live records of `type` whose members-only list names the member. */
  listedRecordIds(userId: string, type: string): string[]

  linksFrom(ids: string[]): RecordLinkRow[]
  /**
   * Whether a ledger entry fixed this Drive file as a decision's material or an attachment (`{ kind: 'drive', fileId }`,
   * with its revision): such a file is never overwritten (google-drive.md "Overwriting").
   */
  driveFileFixed(fileId: string): boolean
  /**
   * The records on which this member made a live link to this Drive file (`drive:<fileId>`, made by them — their AI's put
   * link counts — with the facts kept when linked; a link brought back by an undo has none): while they can still read
   * one of them, the file stays theirs to read (google-drive.md "How long a pick lasts").
   */
  driveLinkSources(userId: string, fileId: string): string[]
  /** Links whose target is a file at exactly one of `paths` (company paths). */
  fileLinksTo(paths: string[]): RecordLinkRow[]
  /** Point these links (source, name, position) at another file path. */
  retargetFileLinks(links: Array<{ sourceId: string; name: string; position: number; targetPath: string }>): void
  /**
   * A department folder renamed by the server (services/departments.ts): records whose readers'
   * folder is at or under `from`, links to files at or under it, and the minutes folder move to `to`.
   */
  moveFolder(from: string, to: string): void
  /**
   * Live records whose readers' folder is `folder` or under it (ids only): 「非公開にする」 takes a
   * まとまり only into a private folder no record is in yet (records.md "Making a 案件・プロジェクト private").
   */
  placedIn(folder: string): string[]
  /** Links naming any of `ids` as their target. */
  linksTo(ids: string[]): RecordLinkRow[]
  replaceLinks(sourceId: string, links: RecordLinkRow[]): void

  states(ids: string[]): RecordStateRow[]
  /**
   * Write a record's server state if its version is still `expectedVersion`
   * (0 = no state yet). false = someone changed it first (nothing written).
   */
  writeState(row: RecordStateRow, expectedVersion: number): boolean
  /**
   * The first of the type's `unique` keys (shared/core/type-create.ts) these values would newly take from another live
   * record (`recordId` null: a record being made; else its values now are what it already held). Asked in the write's
   * transaction before `writeState`, which refuses the same by throwing (adapters/sqlite/record-unique-keys.ts).
   */
  uniqueClash(type: string, recordId: string | null, values: Readonly<Record<string, unknown>>): { key: string; fields: string[]; say: string; holder: string } | null
  /**
   * Every key of the types with `unique` made again from the live records' values (a new version of a type, or a start
   * after an older server ran). In the caller's transaction; returns the combinations several records share.
   */
  rebuildUniqueKeys(types?: readonly string[]): Array<{ type: string; key: string; recordIds: string[] }>

  /**
   * The live records of `of` that point by their field `by` at each of these — the given ids, or the live records of
   * `about` in `state` — and whether all of those are over (in one of `final`). One pass over `of`, however many are asked
   * about; one that none points at is not in the answer.
   */
  belonging(asked: { of: string; by: string; final: readonly string[]; to: { ids: readonly string[] } | { about: string; state: string } }): Map<string, { ids: string[]; settled: boolean }>
  /** Whether a record of `of` that pointed at `id` by its field `by` was removed at or after `since`. */
  removedFrom(asked: { of: string; by: string; id: string; since: string }): boolean

  /** The record's ledger, oldest first. */
  ledger(recordId: string): LedgerEntry[]
  /** The records with a ledger entry made in this AI run, in the order it first wrote them. */
  writtenByRun(runId: string): string[]
  /** The records these AI runs made (not only wrote on), newest first. */
  madeByRuns(runIds: readonly string[], limit: number): string[]
  appendLedger(entry: LedgerEntry): void

  /**
   * 「番の人が最初に開いた」 (records.md "Whose turn it was"): keep the first
   * opening of the record's turn that began at `turnVersion`; false when that
   * turn already has one (nothing changes).
   */
  noteTurnOpened(row: RecordTurnOpenRow): boolean
  /** The record's first openings, one per turn, oldest turn first. */
  turnOpens(recordId: string): RecordTurnOpenRow[]

  /** Live records matching the filter, with only the access columns (bounded by `limit`). */
  candidates(filter: RecordCandidateFilter, limit: number): RecordAccessRow[]
  /**
   * One page of live records matching the filter, ordered by id after `afterId` (null = from the start), access
   * columns only. Reading every page (「決めること」, `.claude/rules/decide-list.md`) means a cap is applied only after
   * the read check: records the member cannot read never push readable ones out.
   */
  candidatePage(filter: RecordCandidateFilter, afterId: string | null, limit: number): RecordAccessRow[]
  /** State, version, last change and the named short server fields (person / date / choice, never a content field) of these records. */
  stateFields(ids: string[], names: string[]): RecordStateFieldsRow[]
  /** The newest `perRecord` ledger rows of each record, without note or content, with only the changes of `fields`. */
  turnEntries(ids: string[], perRecord: number, fields: readonly string[]): RecordTurnEntryRow[]
  /** Each record's newest ledger row whose action is one of `actions`: who wrote it (no note, no content). */
  newestEntries(ids: string[], actions: readonly string[]): RecordEntryActorRow[]
  /** Each record's newest ledger row that moved its state (its create included): who wrote it, through which screen. */
  arrivals(ids: string[]): RecordArrivalRow[]
  /** Full rows of live records, any order. */
  byIds(ids: string[]): RecordRow[]
  /**
   * What each approval request's words come from, by its fixed content (its newest version): `record` it is about (null =
   * none: it makes a new record, or shares a Skill) `meeting` it names as its basis (null = none named) and
   * whether it carries a quote (`quoted`). A request
   * whose content is cleared or unreadable is left out: not known.
   */
  requestSources(approvalIds: string[]): Map<string, { record: string | null; meeting: string | null; quoted: boolean }>
  /** The approval request a plugin's write was made for (a ledger entry's receipt names the write), or null. */
  requestOfOperation(operationId: string): string | null

  head(repo: RecordRepoKey): string | null
  setHead(repo: RecordRepoKey, commitSha: string, at: string): void
  /** Forget every head: the next index run reads every repository in full. */
  clearHeads(): void

  insertAiToken(row: RecordAiTokenRow): void
  /**
   * One more action the AI ran at the member's request with this token (a member-turn token, not bound to a
   * run), only while fewer than `max` were: false = the cap (or no such token). Call inside the action's transaction.
   */
  takeAskedAction(userId: string, tokenId: string, max: number): boolean
  /** The token of this company with this digest (another company's never matches). */
  aiTokenByHash(tokenHash: string): RecordAiTokenRow | null
  /** End one of the member's tokens; false when it is not theirs (or already ended). */
  revokeAiToken(userId: string, tokenId: string, at: string): boolean
  /**
   * End the member's live tokens of this consultation that are not bound to a run (a new turn's token
   * replaces them: records.md "When the record tools are missing"); how many were ended.
   */
  revokeConversationAiTokens(userId: string, conversationId: string, at: string): number
  liveAiTokens(userId: string, now: string): number
  /** Forget tokens that expired before `before`. */
  pruneAiTokens(before: string): void
  /** Keeps what the member's AI was handed in this consultation; one already kept keeps its first time. */
  noteHanded(userId: string, conversationId: string, handed: readonly Handed[], at: string): void
  /** What the consultation had been handed by `until` (included). */
  handedTo(userId: string, conversationId: string, until: string): Handed[]
  /** The oldest kept of the company, or null. */
  handedSince(): string | null
  pruneHanded(before: string): void

  problems(limit: number): RecordProblemRow[]
  /** Replace the problems of these paths in one repository (all of its problems when `paths` is null). */
  replaceProblems(repo: RecordRepoKey, paths: string[] | null, problems: RecordProblemRow[]): void
}

/**
 * The ledger's rows by delivery number (records.md "Delivery order"), for another area that follows the ledger (a job's
 * event scan). The one way such an area reads `record_ledger` / `record_ledger_seq`: the ledger's shape stays the records
 * area's to change (tests/unit/layering.test.ts "areas: one way in").
 */
export interface RecordLedgerReader {
  /** The company's newest delivery number given so far (0: none). */
  seqNow(): number
  /** One record's rows with a delivery number in (`afterSeq`, `upToSeq`], in delivery order, at most `limit` (with the record's type). */
  eventsOf(recordId: string, afterSeq: number, upToSeq: number, limit: number): LedgerEventRow[]
  /**
   * The company's rows into `toState` (a real change: the state before differs) of records of `type`, with a delivery
   * number in (`afterSeq`, `upToSeq`], in delivery order, at most `limit`.
   */
  eventsInto(type: string, toState: string, afterSeq: number, upToSeq: number, limit: number): LedgerEventRow[]
  /**
   * The company's rows of `action` on records of `type` that stayed in `state` (the state before and after it), with a
   * delivery number in (`afterSeq`, `upToSeq`], in delivery order, at most `limit` (a meeting linked after its reading).
   */
  actionsIn(type: string, state: string, action: string, afterSeq: number, upToSeq: number, limit: number): LedgerEventRow[]
  /**
   * The delivery number of the record's first row into `state` (a real change), or of its first row when `state` is null:
   * `{ seq }` (null when that row has none: written before delivery numbers), or null when there is no such row.
   */
  firstSeq(recordId: string, state: string | null): { seq: number | null } | null
  /**
   * Read only: the records of `type` with a row whose delivery number is in (`afterSeq`, `upToSeq`], each with its
   * newest such number, in delivery order, at most `limit` rows read (a reader's 「前に見たときから変わった物」).
   */
  changedOfType(type: string, afterSeq: number, upToSeq: number, limit: number): Array<{ recordId: string; seq: number }>
}
