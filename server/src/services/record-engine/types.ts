import type { RunWriting } from '../../ports/run-subjects'
import type { NoticesTogether } from '../../ports/notifications'
import type { ConcernedReading } from '../record-access'
import type { LedgerEntry, LedgerValue, LedgerVia } from '../../../shared/core/record-ledger'
import type { OwnAiMakes } from '../own-ai-makes'
import type { TypeRetirementReason } from '../../../shared/core/type-retirement'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { TokenDigest } from '../../ports/key-broker'
import type { RecordAudience } from '../../ports/records'
import type { RecordFileWriter } from '../../ports/record-files'
import type { HandedFileVersions } from './reviewed-files'
import type { Transactions } from '../../ports/transactions'
import type { Member } from '../access'
import { refuse, type Refusal } from '../outcome'
import type { AcceptanceQuestion } from '../task-acceptance'
import type { Role } from '../../../shared/core/roles'

/**
 * After an action ran (its state and ledger written): what happened, for a lane that reacts to it
 * (plan C5: a meeting read moves its まとまり to a business plugin's step). Bound once
 * (`useAfterAction`); a listener's failure never changes the action's answer.
 */
export type AfterActionListener = (member: Member, actor: ActorInput, done: { recordId: string; type: string; action: string; toState: string | null }) => Promise<void>

/** Who holds a business role on a record (plan C3; services/plugins/plugin-roles.ts implements it). */
export interface RoleHolders {
  holdsOnRecord(companyId: string, type: string, recordId: string, role: string, userId: string): boolean
  /** A role's label as the plugin owning `type` declares it, or null. */
  labelOnType(companyId: string, type: string, role: string): string | null
}

export interface RecordEngineDeps {
  companyData: CompanyDataSource
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does through the engine. */
  concerned?: ConcernedReading
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  files: RecordFileWriter
  /**
   * A handed-over file's version now (reviewed-files.ts): the OK of 「見てもらう」 is checked against it. Absent → an OK of
   * a hand-over that attached files is refused (`REVIEWED_FILE_UNCHECKED`), never written on a guess.
   */
  handedFiles?: HandedFileVersions
  /** Department folders the member manages (`dept_manager` in `who`). */
  managedFolders: (companyId: string, userId: string) => string[]
  isMember: (companyId: string, userId: string) => boolean
  /** The member's role in the company, or null (an assignee must be able to read the record). */
  roleOf: (companyId: string, userId: string) => Role | null
  /**
   * The notices for these members (the people named on the record whom the entry concerns).
   * `change` says which ledger entry it was (services/notifications.ts), which keep only kind,
   * record, version and actor — never a value. Called without `change` it does nothing more:
   * the `records` push signal is `recordChanged`'s.
   */
  notify: (companyId: string, userIds: string[], change?: RecordChange) => void
  /**
   * A record changed (any ledger entry): every member who can read it now gets the content-free
   * `records` push signal (services/record-signal.ts; notifications.md "The push signal"). None
   * without it.
   */
  recordChanged?: (companyId: string, recordId: string) => void
  /**
   * A ledger entry was written (after its transaction): the record's followers that act on a change (a copy into a
   * company spreadsheet, services/sheet-copies.ts `follow`). Every writer of a state or field change (act, undo, create,
   * the service and outside writers) and of who reads it (share, invite, remove members, make private) calls it once per
   * entry; a link change does not. It never throws
   * into the engine and is not awaited.
   */
  recordWritten?: (companyId: string, change: RecordChange) => void
  /**
   * Is this (NFC) path a folder of the company repository's shared branch? null when that cannot
   * be told (no repository yet, git failed). Used by `checkPlace` before a create / share names a
   * folder (audit B-M1: a missing folder answers like a private one). Absent → not checked.
   */
  folderExists?: (companyId: string, path: string) => Promise<boolean | null>
  /**
   * Does the company have its shared folder (services/company-folder.ts)? Without one a path on a
   * member's PC means nothing to anyone else: new company-path links, attached file versions and
   * file materials are refused (409 NO_COMPANY_FOLDER); such a company links a Drive file or an
   * owner-only file of the member's PC instead ("Drive and PC file links"). A Drive file
   * is linked in every company; a PC file a company with the folder refuses (409
   * FILE_LINK_KIND_NOT_HERE). Absent → yes.
   */
  hasCompanyFolder?: (companyId: string) => boolean
  /** Digests an output's item key into its id (minutes.md "Outputs made once"); absent → by title only. */
  tokenDigest?: TokenDigest
  /**
   * The absent members this member covers today (代わりの人, services/absences.ts,
   * the one resolution point): `who` may then also be met as one of them. None without it.
   */
  actsFor?: (companyId: string, userId: string) => string[]
  /**
   * Acceptance (引き受け, records.md "Acceptance"; services/task-acceptance.ts): is a request
   * someone else was asked to do accepted by itself (the company's setting)? Without it every
   * request is accepted at once (as before version 7 of the task type).
   */
  autoAccepts?: (companyId: string, q: AcceptanceQuestion) => boolean
  /** The fields a 業務の関数's answer was put into, by the record's version, with the function's label as `member` may know it (routes/record-ai-computed.ts). */
  computedFields?: (member: Member, recordId: string) => Array<{ version: number | null; field: string; label: string }>
  /**
   * Does the company want the AI's homework of a meeting as proposals (案, `PROPOSALS`;
   * TaskSettings.meetingTasks `propose`)? Without it the AI's creates start as before.
   */
  proposesFromMeeting?: (companyId: string) => boolean
  /**
   * After an action was written (state and ledger committed): a core service that must follow up
   * on a person's action (the inbox: 「もう返した」 drops the prepared reply drafts). Never throws
   * into the engine; nothing is undone when it fails.
   */
  afterAct?: (companyId: string, change: RecordChange) => void
  /**
   * The company's now (`YYYY-MM-DDTHH:MM`, its time zone) and its own holidays, for a core
   * argument default counted in business days (`ARG_DEFAULTS`, task version 12). Without it:
   * the default zone's now and no company holidays.
   */
  companyDay?: (companyId: string) => { now: string; holidays: string[] }
  /** The company's time zone (the day a history line is filed under); absent → `DEFAULT_COMPANY_TIME_ZONE` (Japan). */
  timeZoneOf?: (companyId: string) => string
  /**
   * The company's reply 目安 (`YYYY-MM-DD`) for a message received at `receivedAt` (task settings:
   * 翌営業日 / 当日中 + cutoff, the company's holidays; `replyTarget`): the due of a request the AI
   * makes from a message without a deadline (inbox.md "A task from a message"). Without it: the
   * default settings and no company holidays.
   */
  replyGuideline?: (companyId: string, receivedAt: string) => string
  /**
   * 「使う機能」 (shared/core/features.ts, records.md "Features on and off"): are records of this
   * type 「見るだけ」 now (its feature is off)? Then nothing of it is created and no action, undo
   * or link change runs on it (409 FEATURE_OFF); reading is unchanged. Absent → never.
   */
  featureOff?: (companyId: string, type: string) => boolean
  /**
   * Why a migration keeps this type 「見るだけ」 now, or null (`services/type-retirement.ts`, records.md "Retired
   * types"): like a feature that is off — composition.ts folds it into `featureOff` too, so every check above
   * covers it — and this says which words the refusal carries. Absent → never.
   */
  typeRetirement?: (companyId: string, type: string) => TypeRetirementReason | null
  /** The member's own 「画面に出す物」: what their AI, working by itself, may not make (services/own-ai-makes.ts). Absent → anything. */
  ownAiMakes?: OwnAiMakes
  /**
   * 「AI に完了を頼めるようにする」 (records.md "The AI at the member's request"): is the member's own setting
   * on now (services/work-switches.ts `isOn(…, 'aiCompletes')`)? Asked before the write and again inside its
   * transaction. Absent → off (the AI is refused, fails closed).
   */
  aiAskedOn?: (companyId: string, userId: string) => boolean
  /**
   * The execution run's fence at the write (services/ai-runs.ts `writeFence`; records.md "Execution runs"): asked
   * inside the write's transaction for an AI actor bound to a run (`runId` + `runGeneration`), so a stop, a re-claim
   * or a lease that ran out during the request's awaits writes nothing. Absent → not asked.
   */
  runFence?: (member: Member, run: { id: string; generation: number }, writing?: RunWriting) => Refusal | null
  /**
   * The audience (範囲, records.md "Audiences") every record of this type is in now, whoever decides it — the engine
   * is not told who; null = none. Asked in the write itself. Absent → none.
   */
  typeAudience?: (companyId: string, type: string) => RecordAudience | null
  /**
   * The folder the records of this type are put in by whoever decides it (the engine is not told who); `folder: null` =
   * none said, null = it cannot be told (nothing is made on it). Absent → none said.
   */
  typePlace?: (companyId: string, type: string) => { folder: string | null } | null
  /**
   * 全社 is a choice (records.md "全社 is a choice"): must a create now say where it goes? True once
   * every active member's app names 全社 explicitly (`place: 'company'`, lib/client-version.ts
   * `EXPLICIT_PLACE_CLIENT_COMMIT_DATE`); then nothing given is refused (400 `PLACE_REQUIRED`) instead
   * of read as the whole company, as released apps mean it. Absent → false (the transition's start).
   */
  placeRequired?: (companyId: string) => boolean
}

/**
 * A Google Drive file the Google connector checked for the linking member (records.md "Drive and PC file links"): one of their own live picks, opened with their own `drive.file`
 * token, its revision, name, type and the sha256 of the content ACB read (null when it could not).
 * Only the route hands it over (services/google-drive.ts `linkable`), never a request body.
 */
export interface VerifiedDriveFile {
  fileId: string
  revisionId: string | null
  name: string
  mimeType: string | null
  sha256: string | null
}

/** The entry a notify is about (the record's type and its server fields after the entry). */
export interface RecordChange {
  type: string
  entry: LedgerEntry
  fields: Record<string, LedgerValue>
  /** Written by a run that brings in many: what is told outside ACB waits for its end (services/notifications.ts `tellTogether`). */
  together?: NoticesTogether
}

/**
 * Who is acting, decided by the route from the credential (records.md "Who
 * is acting"): the member's session → human; a record token → their AI. A
 * body field saying otherwise is ignored.
 */
export interface ActorInput {
  kind: 'human' | 'ai'
  /** For an AI: which one (the agent the token was issued for). */
  source?: string
  /**
   * Provenance, recorded in the ledger and NEVER used to authorize anything:
   * for a person, what their app reports (it can say anything); for the AI,
   * the conversation of its token. `proposedBy: 'ai'` only for a person.
   */
  conversationId?: string | null
  proposedBy?: 'ai' | null
  /** For the AI: the execution run its token is bound to (S10b; from the token, never the body). */
  runId?: string | null
  /**
   * For the AI: the generation of that run its token is bound to (from the token, never the body). Only with it is
   * the run fenced again at the write (`runFence`); a server service naming a run it already ended (a put-back after
   * a failed run) passes none.
   */
  runGeneration?: number | null
  /**
   * For a person: the plugin screen the call came through (its bridge, plan 4b B6;
   * services/operations/door.ts sets it, never a body). The action's `via` must
   * then include `plugin`; the ledger keeps it.
   */
  via?: LedgerVia | null
  /** For a person, set by the server only: the work on a site whose end takes this action for them (`LedgerEntry.siteRunId`). */
  siteRunId?: string | null
  /**
   * For the AI: the record token of a turn the member started (records.md "The AI at the member's request"),
   * from the token, never the body — null for a run's token, a consultation's token an app did not mark, and
   * a person. Only with it may the AI run an `ai_on_request` action; its count is the per-turn cap.
   */
  askedTurn?: { tokenId: string } | null
  /**
   * For the AI, set by the server only (never from a token or a body): it moves the record right after this member's
   * own press (they said which 案件 a meeting is about), so the entry keeps who asked (`LedgerEntry.askedBy`). It
   * authorizes nothing.
   */
  afterPress?: true
  /**
   * For the AI: whether the credential it acts by (its record token) still holds now — synchronous, from the route
   * (routes/record-ai-auth.ts `aiActor`). A service that awaited something asks it before anything leaves for the
   * outside and before a write (`actorGone`); absent (a person, a server service) = nothing to ask.
   */
  held?: () => boolean
}

/** The actor's credential was lost since the request was let in (`ActorInput.held` answered false): fail closed. */
export const actorGone = (actor: { held?: () => boolean } | null | undefined): boolean => !!actor?.held && !actor.held()

/** The answer when `actorGone`: the record token's own 401, nothing of what was read or prepared. */
export const credentialGone = (): Refusal => refuse('unauthorized', 'Unauthorized', { code: 'UNAUTHORIZED' })

