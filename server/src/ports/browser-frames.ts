/**
 * Writes within frames (agent-browser.md "Writes within frames"): a run's frames and the writes permitted, from the
 * company handle (`CompanyData`) — every method limited to that company. The rules (which move is allowed when) are
 * services/browser-frames.ts alone; the table's CHECKs and triggers (db/schema/browser-frames.ts) are the second layer.
 */
import type { BrowserResultWord } from '../../shared/core/browser-result'
import type { BrowserDraftTrialResult, BrowserTrialResult } from '../../shared/core/browser-trial'
import type { BrowserRequestPageState, BrowserRequestState } from '../../shared/core/browser-request'

export type FrameRunState = 'waiting' | 'open' | 'locked' | 'ended'
export type FrameWriteState = 'permitted' | 'done' | 'verified' | 'not_sent' | 'unknown' | 'refused'

export interface FrameRunRow {
  id: string
  userId: string
  host: string
  deviceId: string | null
  conversationId: string | null
  source: 'skill' | 'adhoc'
  skill: string | null
  declarationHash: string | null
  files: string | null
  /** A Skill run: the approval row (`browser_skill_approvals.seq`) it started on; any other row since ends it. */
  approvalSeq: number | null
  planHash: string
  /** sha256 of the card's one-time approval value (null when the run opened without a card). */
  approvalTokenHash: string | null
  state: FrameRunState
  approval: 'card' | 'pre_approved' | null
  approvedAt: string | null
  endReason: string | null
  createdAt: string
  expiresAt: string
  endedAt: string | null
}

export interface FrameRow {
  idx: number
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  /** The exact raw query the address must carry (agent-browser.md "A write with an exact query"); null: none. A row made
   *  before the column existed reads null. */
  query: string | null
  /** Canonical JSON of the fixed body fields. */
  fields: string
  max: number
  used: number
  /**
   * Canonical JSON of the frame's promise fields `{ body?, bind? }` from its Skill's `browser.yaml` (agent-browser.md "The
   * run's promise"); null when none were declared (an ad-hoc plan; a row made before the column).
   */
  promise: string | null
  /** `person`: a write the person sends from ACB (`confirm: person`): a permit needs their press. Null: none (a row made
   *  before the column; an ad-hoc plan). */
  confirm: 'person' | null
}

export interface FrameWriteRow {
  seq: number
  frameIdx: number
  state: FrameWriteState
  reason: string | null
  permittedAt: string
  permittedMonoMs: number | null
  permittedBoot: string | null
  settledAt: string | null
}

/** The person's answer about a write in doubt (「済んでいた」 / 「されていなかった」), who and when; kept as given. */
export interface FrameWriteConfirmRow {
  seq: number
  answer: 'done' | 'not_done'
  confirmedBy: string
  confirmedAt: string
}

/** The id a done write's answer named, for a frame a later `{made:<n>}` refers to (the only page value kept). */
export interface FrameMadeRow {
  seq: number
  frameIdx: number
  made: string
}

/** One row of the write ledger (agent-browser.md "The write ledger across requests"): a permitted write's target. */
export interface WriteLedgerRow {
  runId: string
  seq: number
  userId: string
  host: string
  /** The outside account the write went to as this server knows it (today: the member's own login, `member:<user id>`). */
  account: string
  /** `sha256:` of the target (method, `_method`, path with its raw query): never the path as text. */
  target: string
}

/**
 * A write in doubt on a domain × account: still `permitted` / `unknown`, or `refused` by the site but never read again and
 * found unchanged (agent-browser.md "Sent is not done") — and nobody answered about it.
 */
export interface WriteDoubtRow {
  runId: string
  seq: number
  target: string
  state: 'permitted' | 'unknown' | 'refused'
  permittedAt: string
  /** The frame the write fitted (the reviewed declaration's or the card's words, never the page's). */
  frame: Omit<FrameRow, 'used' | 'max' | 'idx' | 'promise' | 'confirm'>
}

export type FramePressState = 'waiting' | 'pressed' | 'used' | 'gone'
/** A held write registered for the person's press (`confirm: person`; PressLife.tla): digests only, never a value. */
export interface FramePressRow {
  seq: number
  frameIdx: number
  fingerprint: string
  pressTokenHash: string
  state: FramePressState
  registeredAt: string
  expiresAt: string
  registeredMonoMs: number
  registeredBoot: string
  pressedBy: string | null
  pressedAt: string | null
  usedWrite: number | null
}

/** A run under test's result as kept (shared/core/browser-trial.ts). */
export type FrameTrialResultRow = BrowserTrialResult
export type FrameDraftTrialResultRow = BrowserDraftTrialResult


/** One application as one operation (shared/core/browser-request.ts): digests only, never a value. */
export interface BrowserRequestRow {
  id: string
  userId: string
  origin: string
  capability: string
  item: string
  host: string
  pages: number
  version: number
  payloadDigest: string
  parts: string[]
  state: BrowserRequestState
  pressTokenHash: string | null
  pressedVersion: number | null
  pressedBy: string | null
  pressedAt: string | null
  pressedMonoMs: number | null
  pressedBoot: string | null
  pressBatch: string | null
  sendingRunId: string | null
  admittedAt: string | null
  pageStates: BrowserRequestPageState[]
  readBack: 'none' | 'same' | 'differ'
  endReason: string | null
  createdAt: string
  endedAt: string | null
}

/** The columns an application's move may change (compare-and-set on its state and version). */
export type BrowserRequestChange = Partial<Pick<BrowserRequestRow, 'state' | 'version' | 'payloadDigest' | 'parts' | 'pressTokenHash' | 'pressedVersion'
  | 'pressedBy' | 'pressedAt' | 'pressedMonoMs' | 'pressedBoot' | 'pressBatch' | 'sendingRunId' | 'admittedAt' | 'pageStates' | 'readBack' | 'endReason' | 'endedAt'>>

/** Which wait of a business record a run works for (`browser_frame_run_steps`); `arrival`: the ledger version that brought it there. */
export interface FrameRunStep { recordId: string; pluginId: string; step: string; arrival: number; list: { id: string; row: number } | null }
/** A marked run as `on_result` asks about it: how it stands, the result its app said, and its writes in the order they were let go. */
export interface FrameRunStepWork extends FrameRunStep {
  runId: string
  ended: boolean
  /** `other`: a word this server does not know. */
  result: BrowserResultWord | 'other' | null
  writes: Array<{ state: FrameWriteState; target: string | null; account: string | null; confirmed: 'done' | 'not_done' | null }>
}

/** What the company's business steps say about sending, asked by the frames service (the rules: services/plugins/step-sends.ts). */
export interface BrowserSendRules {
  /** The company Skills the business steps name: `own`, those of the step this consultation was started from; `others`, the rest. */
  stepSkills(member: { companyId: string; userId: string }, conversationId: string | null): { own: string[]; others: string[] }
  /**
   * Another work of the same record's step already sent to this destination, or may have (asked inside the permit's
   * transaction): the latest such send, or null when this one may go. `listRow`: the application this write is a list's
   * row of — earlier rows of that list are the same work.
   */
  sentBefore(member: { companyId: string; userId: string }, run: { id: string; conversationId: string | null; host: string }, target: string, listRow: string | null): SentBefore | null
}

/** What the person is told of a closed destination: every send of it there has been, the run asking included. */
export interface SentBefore {
  /** The latest send known to have gone in; where none is, the latest. */
  at: string
  userId: string
  /** None is known to have gone in. */
  unsure: boolean
  /** Another send was made after the one told of, and is not known to have gone in. */
  later: boolean
  count: number
  /** The latest send (its run and seq): another one since the person was asked, and their answer no longer holds. */
  last: string
}

export interface BrowserFrameRepository {
  /** Mark a run for a step (only at its start: the trigger). */
  insertRunStep(runId: string, mark: FrameRunStep, createdAt: string): void
  /** The step a run is marked for, or null. */
  runStep(runId: string): FrameRunStep | null
  /** How the app said a marked run ended; a `done` is `unknown` until this server bears it out. */
  setRunStepResult(runId: string, result: BrowserResultWord): void
  /** Every run marked for a record's step, whoever's, in the order they began. */
  worksOfStep(recordId: string, pluginId: string, step: string): FrameRunStepWork[]
  /**
   * The writes to this destination that went in, or may have, among the works of consultations started from this very
   * record's step (anyone's), in the order they were made, leaving out `exceptRun`'s ('': none). Not counted: `not_sent`, a refused write read again and found
   * unchanged, one its person answered was not done; and, with `exceptListOf`, the rows of the same list as that member's
   * application (the same `origin`).
   */
  sendsForStep(of: { recordId: string; pluginId: string; step: string }, host: string, target: string, exceptRun: string, exceptListOf: { userId: string; applicationId: string } | null): Array<{
    permittedAt: string
    settledAt: string | null
    /** Closed because no report came: `settledAt` is when it was closed, not when the send was over. */
    unanswered: boolean
    userId: string
    /** Known to have gone in. */
    done: boolean
    runId: string
    seq: number
  }>
  /** What a press that says 「もう一度送る」 is for; null: an ordinary press. */
  resendPress(runId: string, seq: number): { target: string; seen: string } | null
  /** Only beside its press's insert. */
  insertResendPress(runId: string, seq: number, row: { target: string; seen: string }): void
  /** Put a run under test (only in its start's transaction: the trigger). */
  insertTrial(runId: string, createdAt: string): void
  /** Whether the run is under test. */
  isTrial(runId: string): boolean
  /** The run under test's result, or null while it has none. */
  trialResult(runId: string): FrameTrialResultRow | null
  /** Keep its result (once: false when one is there already). */
  insertTrialResult(row: FrameTrialResultRow): boolean
  /** The latest results for a Skill (by its path), newest first; `userId`: only that member's. */
  trialResults(skill: string, userId: string | null, limit: number): FrameTrialResultRow[]
  /** The draft a 送らない試し's run came from (no longer started: a run from before), or null. */
  runDraft(runId: string): { draftId: string; draftVersion: string } | null
  /** Which draft (and version) a real run's frames came from — only at its start, while it waits for the card (the trigger). */
  insertDraftRun(runId: string, draftId: string, draftVersion: string, createdAt: string): void
  /** The draft a real run's frames came from, or null (a Skill's, an ad-hoc plan's or a trial's run). */
  draftRun(runId: string): { draftId: string; draftVersion: string } | null
  /** The latest 送らない試し results kept for one author's draft (none is added now), newest first. */
  draftTrialResults(draftId: string, userId: string, limit: number): FrameDraftTrialResultRow[]
  request(id: string): BrowserRequestRow | null
  requestAt(origin: string, capability: string, item: string): BrowserRequestRow | null
  requestsOfOrigin(origin: string): BrowserRequestRow[]
  /** The applications a frames run was admitted to send. */
  requestsSentBy(runId: string): BrowserRequestRow[]
  insertRequest(row: Pick<BrowserRequestRow, 'id' | 'userId' | 'origin' | 'capability' | 'item' | 'host' | 'pages' | 'payloadDigest' | 'parts' | 'createdAt'>): void
  /** Compare-and-set: changes the row only while it is still in `from` state at `fromVersion`; false otherwise. */
  updateRequest(id: string, from: BrowserRequestState, fromVersion: number, change: BrowserRequestChange): boolean
  /** Which application's page a frames write is (none: not an application's write). */
  requestWrite(runId: string, seq: number): { requestId: string; page: number } | null
  insertRequestWrite(runId: string, seq: number, requestId: string, page: number): void
  /**
   * A press card's registration (its one-time value's digest, when and in which process it was made). `listApprovalSeq`: a
   * list's card, good only for runs of exactly that Skill approval; null: a card of 1 to 5 applications.
   */
  requestCard(tokenHash: string): { userId: string; registeredMonoMs: number; registeredBoot: string; listApprovalSeq: number | null } | null
  insertRequestCard(card: { tokenHash: string; userId: string; registeredMonoMs: number; registeredBoot: string; createdAt: string; listApprovalSeq: number | null }): void

  run(runId: string): FrameRunRow | null
  /** The run not ended on this domain, if any (at most one: a unique index). */
  liveRunOn(host: string): FrameRunRow | null
  /** The member's runs not ended, or ended with a write still `permitted` (leaving settles them). */
  unsettledRunsOf(userId: string): FrameRunRow[]
  /** Runs on this domain (ended ones included) with a write still `permitted`. */
  runsInFlightOn(host: string): FrameRunRow[]
  insertRun(run: FrameRunRow, frames: Array<Omit<FrameRow, 'used'>>): void
  /** One more frame of a run under way (services/browser-frames.ts `frameAdd`: always one the person presses). */
  addFrame(runId: string, frame: Omit<FrameRow, 'used' | 'confirm'> & { confirm: 'person' }): void
  /** The run's promise as the app sent it (canonical JSON), or null when none was made. */
  promise(runId: string): string | null
  /** Keep the run's promise (once; only before its first permit: the trigger). False when one is there already. */
  insertPromise(runId: string, content: string, createdAt: string): boolean
  /** What the person added to the promise since, in order (canonical JSON each). */
  promiseAdds(runId: string): string[]
  insertPromiseAdd(runId: string, seq: number, content: string, addedBy: string, addedAt: string): void
  /** The refused writes of this run the app read again and found unchanged (their write numbers). */
  refusalChecks(runId: string): number[]
  /** Keep that a refused write was found unchanged (once; only beside a `refused` write: the trigger). */
  insertRefusalCheck(runId: string, seq: number, checkedAt: string): boolean
  frames(runId: string): FrameRow[]
  writes(runId: string): FrameWriteRow[]
  /** Compare-and-set of the run's state (and what moves with it); false when the state was not `from`. */
  setRunState(runId: string, from: FrameRunState, to: FrameRunState, change: { approval?: 'card' | 'pre_approved'; approvedAt?: string; endReason?: string; endedAt?: string }): boolean
  /** One more unit of the frame, only while `used < max`; false when used up. */
  takeUnit(runId: string, idx: number): boolean
  insertWrite(runId: string, write: Omit<FrameWriteRow, 'settledAt' | 'reason'>): void
  /** The person's answers about this run's writes in doubt. */
  confirms(runId: string): FrameWriteConfirmRow[]
  /** The person's answer, once per write (false when one is there already: the primary key). */
  insertConfirm(runId: string, row: FrameWriteConfirmRow): boolean
  /** What this run made: the ids its done writes' answers named (`browser_frame_made`). */
  made(runId: string): FrameMadeRow[]
  /** Keep what a done write made (once per write; only beside a `done` write of that frame: the trigger). */
  insertMade(runId: string, row: FrameMadeRow, recordedAt: string): void
  /** Keep a permitted write's target in the ledger (the permit's transaction; once per write). */
  insertLedger(row: WriteLedgerRow, recordedAt: string): void
  /**
   * The writes in doubt on this domain for this outside account, of any run (ended ones included, whatever their age):
   * the ledger's rows whose write is `permitted` or `unknown` with no answer of the person, or `refused` with no answer and
   * not found unchanged — unless a later write of the same run to the same target is `done` (the run's own corrected try
   * settled it). Oldest first. `target`: only that target's (the permit's check, an indexed lookup); `exceptRun`: leave out
   * that run's refused writes (its own corrected try goes on).
   */
  ledgerDoubts(host: string, account: string, target?: string, exceptRun?: string): WriteDoubtRow[]
  /** Every write of the company in doubt by that same rule, whatever its site or member. */
  writesInDoubt(): Array<{ runId: string; seq: number }>
  /** Compare-and-set of a write's state; false when it was not `from`. */
  setWriteState(runId: string, seq: number, from: FrameWriteState, to: FrameWriteState, change: { settledAt: string; reason?: string | null }): boolean
  /** The run's press confirmations, by seq. */
  presses(runId: string): FramePressRow[]
  insertPress(runId: string, row: FramePressRow): void
  /** Compare-and-set of a confirmation's state (with who pressed, or the write its permit made); false when it moved. */
  setPressState(runId: string, seq: number, from: FramePressState, to: FramePressState, change?: { pressedBy?: string; pressedAt?: string; usedWrite?: number }): boolean
}
