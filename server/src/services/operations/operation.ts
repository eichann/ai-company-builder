/**
 * What one business operation declares (one file each, listed in registry.ts), and the tools the door hands it.
 *
 * An operation reads or writes one source (出どころ: the company's records, its 任せた仕事) and is exactly one kind;
 * the two decide its tools, written once per source in the door whichever entrance calls. For records:
 * - `read`: reads in the call's scope; no write;
 * - `declared-action`: runs one action its record type declares (`via`); no field written directly;
 * - `approval-request`: makes an approval request, never runs the operation (approving and sending are the core's
 *   cards, on the person's own screen);
 * - `compute`: runs one of the plugin's 業務の関数 (shared/core/plugin-compute-declaration.ts) on the caller's values
 *   and the records it may read now; writes nothing, calls no other operation.
 * Who calls, through which entrance, in which scope, and whether that still holds is the door's (door.ts): an
 * operation file never sees the member, the plugin or the services — it imports only this file, zod and shared/
 * (tests/unit/door-paths.test.ts).
 */
import type { LedgerCause, LedgerValue } from '../../../shared/core/record-ledger'
import type { z } from 'zod'
import { PLUGIN_BRIDGE_REFUSED } from '../../../shared/types/plugin-bridge'
import { ok, refuse, type Outcome } from '../outcome'
import type { CountAnswer, SumAnswer } from '../../../shared/core/record-aggregates'
import type { HandedDetail, HandedQueryResult, HandedRecord } from './handed'
import type { LedgerEntry } from '../../../shared/core/record-ledger'
import type { WorkInput } from '../../../shared/core/works'
import type { ApprovalRequested, ApprovalView } from '../../../shared/types/approvals'
import type { WorkListAnswer, WorkView } from '../../../shared/types/works'
import type { PluginStepProcedurePin } from '../../../shared/core/plugins'
import type { ConnectorRole } from '../../../shared/core/connector-roles'
import type { DoorMailMessages, DoorMailThread } from '../../../shared/types/door-mail'
import type { ScreenMails } from '../../../shared/types/screen-mails'

/**
 * The entrances that call the door. An operation names the ones it is open to (`surfaces`) and nothing else of them:
 * which entrance a call came through is the door's, never the operation's (tests/unit/door-paths.test.ts).
 */
export const SURFACES = ['bridge', 'phone', 'ai'] as const
export type Surface = typeof SURFACES[number]
/**
 * The entrances where a call is a person's own press on ACB's own screen, with their session: the phone page. Not a
 * plugin's screen (the plugin wrote it), never an AI. An operation that counts as the person's press (`press: 'person'`:
 * ［任せる］, ［やめる］…) may be open to these alone — its type cannot list another (design 「共通の口」 12/22 §3-3).
 */
export const PRESS_SURFACES = ['phone'] as const satisfies readonly Surface[]
export type PressSurface = typeof PRESS_SURFACES[number]
/**
 * The kinds of operation, an open list: a new kind (later, say, asking a person and waiting for their press, an event
 * for the screen, a pure computation, an outside search) is one more name here and its tools in `ToolsOf` — no
 * existing operation or entrance is rewritten, and the door's tool builders fail to compile until they hand it.
 */
export const OPERATION_KINDS = ['read', 'declared-action', 'approval-request', 'compute', 'outside-write'] as const
export type OperationKind = typeof OPERATION_KINDS[number]

// Each tool keeps to the call's scope itself (the door builds it per caller): a record outside it, one the caller
// cannot read now, or an operation the caller's declaration does not let this entrance ask for is the one refusal.
// A read answers with records built from the handed fields only (handed.ts): a field the plugin does not hand to
// this entrance is neither in an answer nor usable to search or sort by.
export interface ReadTools {
  /** Records of one type of the scope, through the core's query (its read filters, as the caller). */
  query(body: { type: string }): Outcome<HandedQueryResult>
  /** A record of the scope the caller can read now, with only its links to records of the scope (no file links); else null. */
  record(recordId: string): HandedDetail | null
  /** How many records of one handed type the caller reads now (filters and `by` on handed fields only). */
  count(body: { type: string; by?: string; state?: unknown; fields?: unknown }): Outcome<CountAnswer>
  /** The total of one handed number field over those records (filters and `by` on handed fields only). */
  sum(body: { type: string; field: string; by?: string; state?: unknown; fields?: unknown }): Outcome<SumAnswer>
  /** The names of those of `ids` held in a handed person field of a record the caller reads now. */
  names(ids: readonly string[]): Outcome<{ people: Record<string, string> }>
  /** The plugin's roles the caller holds. */
  roles(): Outcome<{ roles: string[] }>
  /** The plugin's writes to the outside system on a record of the scope: where each went, when, and how it ended. */
  history(recordId: string): Outcome<RecordHistoryAnswer>
  /** A record of the scope's own 経緯, as the reader is shown it: the handed fields' and the state's changes, newest first. */
  trail(recordId: string): Outcome<RecordTrailAnswer>
  /** Which records of a handed type the caller reads changed after the cursor: ids and versions only, oldest change first. */
  changes(body: { type: string; cursor?: string }): Outcome<ChangesAnswer>
  /** The state of a request the caller made from this plugin's screens, alone. */
  approvalState(approvalId: string): Promise<Outcome<{ state: ApprovalView['state'] }>>
  okNeeded(recordId: string, action: string, input: Record<string, unknown>): Promise<Outcome<{ oks: Array<{ rule: string; label: string; say: string }>; more: boolean }>>
  /** The caller's own mails (drafts and sent) about a record of the scope, as a screen gets them; only to a plugin whose steps draft mail. */
  mails(recordId: string): Outcome<ScreenMails>
  /** The outside service's own page of a record the caller reads now, built by the server from the record's link (never a screen's URL). */
  page(recordId: string): Promise<Outcome<{ url: string }>>
  /** What this plugin's step made for a record of the scope (the caller's own `.personal/` files; plugin-steps.ts `madeFiles`). */
  madeFiles(recordId: string): Outcome<{ files: Array<{ path: string }> }>
  /**
   * The headings of what is linked to a record of the scope the caller reads now — each a record they read now, as the
   * core shows it (no files); with `hands.bridge` written, only those of a handed type. Never a field: the content
   * opens in ACB.
   */
  linked(recordId: string): Outcome<{ items: LinkedHeading[]; more: boolean }>
}
// The approval requests (services/approvals.ts), reached through the records grant: never an approve or a send.
export interface ApprovalReadTools {
  /**
   * The approval requests of the plugin's operations about a record of the scope, each one the caller may read (the
   * core's card rule): who it waits for by name, how it ended — and, unless `hands.bridge` is written, the fields and
   * the values asked (never the values before) and the approver's words. `approvers`: for each role the plugin
   * declares, the names of its holders (for this record) who read the record now.
   */
  onRecord(recordId: string): Outcome<{ approvals: ApprovalStatusLine[]; approvers: Record<string, string[]> }>
}
// The company's people (the members): only the caller's own.
export interface PeopleReadTools {
  /** Who is calling: their own id and name. */
  me(): Outcome<{ id: string; name: string }>
}
/** One linked record as a heading: what it is, its title, when it last changed, its state. */
export interface LinkedHeading {
  id: string
  /** The record's type, for the screen's own choices; people read `kindLabel`. */
  kind: string
  kindLabel: string
  title: string
  at: string
  state: string | null
  stateLabel: string | null
}
/** One approval request about a record, as a plugin's screen is told of it. */
export interface ApprovalStatusLine {
  id: string
  operation: string
  state: string
  askedAt: string
  /** The fields asked and the values asked (null with `hands.bridge` written: the card is the core's to show). */
  input: { fields: Record<string, string | number | boolean | null> } | null
  /** While pending: the names of those who may approve it now. */
  waitingFor: string[]
  /** Once decided: who decided and when; `note` their words (not with `hands.bridge` written). */
  byName?: string
  at?: string
  note?: string
}
/** How one write ended at one place: done, failed, not known, still on its way, or not tried (the one before failed). */
export type WriteResult = 'done' | 'failed' | 'unknown' | 'waiting' | 'skipped'
export interface RecordHistoryEntry {
  id: string
  at: string
  /** The plugin's operation (`update_deal`), or `undo`. */
  operation: string
  /** A person, or their AI. */
  by: 'person' | 'ai'
  /** Their name, only when they read the record now; else null. */
  byName: string | null
  /** The handed fields it wrote (names only). */
  fields: string[]
  /** ACB's record before → after, of the handed fields only, as the record's 経緯 shows them to this reader (empty: not in ACB yet). */
  changes: Array<{ field: string; before: LedgerValue; after: LedgerValue }>
  /** The reason written with the change (its 経緯's note); null when ACB's record has no entry for it. */
  note: string | null
  /** The records the change named as its source (its materials), each one this reader reads now. */
  from: string[]
  /** The outside system first, then ACB's record. */
  targets: [{ place: 'outside'; label: string; result: WriteResult }, { place: 'acb'; result: WriteResult }]
  undoable: boolean
}
/** Where the record's newest version stands in one of the plugin's company spreadsheets (services/sheet-copies.ts `statusOf`). */
export interface RecordSheetStatus {
  /** The sheet's own label (係数表). */
  label: string
  /** copied: its newest version is there; behind: not yet (an import, or a copy that did not go); on-its-way; unsure: a copy's answer was lost. */
  status: 'copied' | 'behind' | 'on-its-way' | 'unsure'
}
/** `sheets` came after released apps read this answer: optional, so they read it as before (operations contract). */
export interface RecordHistoryAnswer { entries: RecordHistoryEntry[]; sheets?: RecordSheetStatus[] }

/** One change of a record's own 経緯 a screen is told of (`records.trail`). */
export interface RecordTrailEntry {
  /** The record's version this change made. */
  version: number
  at: string
  /** The type's action (`set_confidence`) or the core's own (`create`, `undo`). */
  action: string
  /** Who caused it (shared/core/record-ledger.ts `ledgerCause`): a person, through a plugin's screen, their AI, a run, the server, outside. */
  by: LedgerCause
  /** A person's or an AI's owner's name, only when they read the record now; else null. */
  byName: string | null
  /** The handed fields' and the state's values before → after, as the 経緯 shows them to this reader. */
  changes: Array<{ field: string; before: LedgerValue; after: LedgerValue }>
  /** The reason written with it; null unless every field it changed is shown here. */
  note: string | null
  /** The records it named as its source, each one this screen may open now. */
  from: string[]
}
export interface RecordTrailAnswer { entries: RecordTrailEntry[]; more: boolean }
export interface ChangesAnswer {
  changed: Array<{ id: string; type: string; version: number }>
  /** Where the next call starts (opaque: pass it back as given); the same when nothing changed. */
  cursor: string
  /** More changed than one answer holds: call again with `cursor`. */
  more: boolean
}
export interface DeclaredActionTools {
  /** Run a declared action on a record of the scope as the caller; the answer holds only what the caller may still see. */
  act(recordId: string, action: string, body: Record<string, unknown> & { computed?: unknown }): Promise<Outcome<{ record: HandedRecord; entry: LedgerEntry | null }>>
  /** Make a record the way the plugin declares a create of its type (`hands.bridge.<type>.create`), once per request id. */
  create(body: { type: string; title: string; requestId: string; fields?: Record<string, unknown>; links?: Record<string, unknown>; folder?: string; computed?: unknown }): Promise<Outcome<{ record: HandedRecord; reused?: true }>>
}
export interface ApprovalRequestTools {
  /** Make (never run) an approval request the caller's declaration allows here; the answer is the card as the caller sees it now. */
  request(recordId: string | null, operation: string, input: Record<string, unknown>, computed?: unknown): Promise<Outcome<Omit<ApprovalRequested, 'approval'> & { approval: ApprovalView | { id: string } }>>
  /** Make (never run) an OK request for an action on a record of the scope whose type's rule needs one; the answer as `request`'s. */
  requestAction(recordId: string, action: string, input: Record<string, unknown>): Promise<Outcome<Omit<ApprovalRequested, 'approval'> & { approval: ApprovalView | { id: string } }>>
}

/** A write's answer to a screen: its id and where it stands (never the values before or the card), and the record's version. */
export interface OutsideWriteAnswer {
  operation: { id: string; state: string; undoable: boolean } | null
  record: { id: string; version: number } | null
}
export interface OutsideWriteTools {
  /**
   * 「その場で直す」: the plugin's update operation (its `via` reaches the screen) on fields the screen is handed, at the
   * version it saw, run now only when every field is automatic (else `APPROVAL_REQUIRED`: ask with `approvals.request`);
   * written outside first, then in ACB (the core's typed operation, every check of a person's run).
   */
  correct(recordId: string, operation: string, body: { expectedVersion: number; fields: Record<string, unknown> }): Promise<Outcome<OutsideWriteAnswer>>
  /** ［元に戻す］: an applied change of `correct` on this record, only while it is the record's last change (else `CHANGED_SINCE`). */
  undo(recordId: string, operationId: string): Promise<Outcome<OutsideWriteAnswer>>
}

export interface ComputeTools {
  /**
   * The answer of the plugin's 業務の関数 `name` on `input` (the caller's values, each of its declared kind) and, for a
   * function, the records of its `reads` the caller reads now as handed to this entrance — nothing else goes in.
   */
  run(body: { name: string; input?: Record<string, unknown> }): Promise<Outcome<{ answer: Record<string, unknown> }>>
}

// 任せた仕事 (services/works, through its own rules: who sees what, the moves at the version shown): the caller's own
// and those they check. Never a run, an approval or a send.
export interface WorkReadTools {
  /** The caller's own 任せた仕事 (`mine`) or those they check (`check`), as the caller may see them now. */
  list(view: 'mine' | 'check'): Outcome<WorkListAnswer>
}
/** What an operation says of a draft. Where it was asked from (`source`) is the door's, from the entrance. */
export type WorkDraft = Omit<WorkInput, 'source' | 'conversationId'> & { source?: never; conversationId?: never }
export interface WorkActionTools {
  /** A draft as the caller: nothing runs until they ［任せる］ it (`confirm`). */
  draft(draft: WorkDraft): Promise<Outcome<WorkView>>
  /** ［任せる］, ［やめる］, ［止める］ (shared/core/works.ts `WORK_MOVES`), as the requester. */
  confirm(workId: string, body: { version: number; place?: string }): Promise<Outcome<WorkView>>
  drop(workId: string, body: { version: number }): Promise<Outcome<WorkView>>
  stop(workId: string): Promise<Outcome<WorkView>>
  /** ［続けて頼む］ (クラウド実行 付録F): the requester adds a request to a work waiting for its check, at the version shown. */
  followUp(workId: string, body: { version: number; note: string }): Promise<Outcome<WorkView>>
}

// A business plugin's `start: person` steps (services/plugins/plugin-steps.ts) as runs its screen starts and follows (runs-tools.ts):
// only the screen's own plugin's steps, on a record of the scope the person reads now. The run itself is the person's
// consultation on their PC (their app holds it); the door decides only that it may start, and whose runs a screen sees.
export interface RunStartTools {
  /** Start (pin) the screen's own plugin's `start: person` step on a record of the scope, as the person: what the app needs to open the consultation. */
  start(recordId: string, step: string): Promise<Outcome<RunStartAnswer>>
}
export interface RunReadTools {
  /** The person's own consultations of the screen's own plugin's steps on a record of the scope, newest first. */
  list(recordId: string): Outcome<{ runs: Array<{ conversationId: string; step: string }> }>
}
/** What a run's start answers the app with (never a screen: the app turns it into the run contract's `{ runId, reused }`). */
export interface RunStartAnswer {
  step: { name: string; label: string; procedure: string; connectorRoles: string[]; deliverableFolder?: string }
  pin: PluginStepProcedurePin
}

/**
 * The member's own mail with the counterparts of one record they read now (design 「共通の口」 12/22 §4-2), with their
 * own permission at the mail connector. Never the whole mailbox: no counterpart address, nothing is read.
 */
export interface MailReadTools {
  /** Received and sent messages with the record's counterparts in the last `days` days, header facts only. */
  messages(body: { recordId: string; days: number; cursor?: string }): Promise<Outcome<DoorMailMessages>>
  /** One conversation's messages with the record's counterparts in From, To or Cc, with their text. */
  thread(body: { recordId: string; threadId: string }): Promise<Outcome<DoorMailThread>>
}

/**
 * Each source's tools, by kind — the registry the door dispatches on (by source, then kind; nothing else). A source
 * without a kind's tools has no operation of that kind. A new source (the company folder's files, a connected
 * service) is one more key here and one tool builder in the door.
 */
export interface ToolsOf {
  records: { read: ReadTools; 'declared-action': DeclaredActionTools; 'approval-request': ApprovalRequestTools; 'outside-write': OutsideWriteTools }
  /** The plugin's 業務の関数, the door's own (it computes; it changes nothing of the records it reads). */
  compute: { compute: ComputeTools }
  /** How a record's approval requests stand, within the records grant. */
  approvals: { read: ApprovalReadTools }
  /** The caller as a member of the company. */
  people: { read: PeopleReadTools }
  works: { read: WorkReadTools; 'declared-action': WorkActionTools }
  /** A business plugin's person steps as runs (runs-tools.ts), on the records grant. */
  runs: { read: RunReadTools; 'declared-action': RunStartTools }
  mail: { read: MailReadTools }
}
export type OperationSource = keyof ToolsOf
export type KindOf<S extends OperationSource> = keyof ToolsOf[S] & OperationKind
/**
 * The list and the tools agree both ways (compile errors otherwise): every kind a source has tools for is listed (else
 * its operations could not be declared), and every listed kind has some source's tools (else it names nothing).
 */
type OnlyNever<T extends never> = T
type KindsWithTools = { [S in OperationSource]: keyof ToolsOf[S] }[OperationSource]
export type UnlistedKinds = OnlyNever<Exclude<KindsWithTools, OperationKind>>
export type KindsWithoutTools = OnlyNever<Exclude<OperationKind, KindsWithTools>>

/**
 * `role`: the connector role an operation reads with (`mail.read`…, shared/core/connector-roles.ts). The door asks it of
 * the member's AI: inside a run of a business plugin's step only when the step declares the role (the C4 gate). An
 * operation open to the AI (`ai`) must name one, and be a read: the door refuses any other there (design 「共通の口」 12/22 §3).
 *
 * The entrances that may call an operation. One that counts as the person's own press says so (`press: 'person'`) and is
 * open to the press entrances alone (PRESS_SURFACES); any other may be open to any entrance.
 */
export type OperationSurfaces =
  | { press?: undefined; surfaces: readonly Exclude<Surface, 'ai'>[]; role?: `${ConnectorRole}.read` }
  /** Open to the member's AI: it names the connector role it reads with (the door also refuses any kind but a read there). */
  | { press?: undefined; surfaces: readonly Surface[]; role: `${ConnectorRole}.read` }
  | { press: 'person'; surfaces: readonly PressSurface[]; role?: never }

export type Operation<S extends OperationSource, K extends KindOf<S>, I extends z.ZodType, A = unknown> = OperationSurfaces & {
  /** The contract's name: once released, never removed and never given another meaning. */
  name: string
  /** What it reads or writes (出どころ). */
  source: S
  kind: K
  /** Its arguments (an unknown key or a wrong shape is the door's one refusal). */
  input: I
  /**
   * Its answer: the HTTP status and what it is called in the released contract. Its fields there are read off what `run`
   * answers with (tests/helpers/operation-answers.ts), so a tool answers with its real type, never `unknown`.
   */
  output: { status: 200 | 202; shape: string }
  run(tools: ToolsOf[S][K], input: z.output<I>): Outcome<A> | Promise<Outcome<A>>
}
export type AnyOperation = { [S in OperationSource]: { [K in KindOf<S>]: Operation<S, K, z.ZodType> }[KindOf<S>] }[OperationSource]

export function operation<S extends OperationSource, K extends KindOf<S>, I extends z.ZodType, A>(op: Operation<S, K, I, A>): Operation<S, K, I, A> {
  return op
}

/** The door's one refusal: it tells nothing apart (off, stopped, not here, out of scope, unreadable, missing). */
export const refused = () => refuse('forbidden', PLUGIN_BRIDGE_REFUSED.error, { code: PLUGIN_BRIDGE_REFUSED.code })
/** The bridge has no op of this name (one of another entrance is not told apart). */
export const unknownOp = () => refuse('bad-request', 'unknown op', { code: 'UNKNOWN_OP' })
export { ok, refuse, type Outcome }
