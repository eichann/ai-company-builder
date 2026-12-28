// The connectors whose tools ride on a consultation's record token (`chat-and-agents.md`): one
// provider each, made per turn here and merged by `createRecordTools` (tools.ts). A connector adds
// its provider file and one line under its lane's marker; tools.ts itself does not change. An
// unattended 「AI の番」 still gets only what its step names (`client/shared/ai-turn-steps/`).
import { createDriveTools, type DrivePicking } from '../features/google/drive'
import { createInboxTools } from '../features/inbox/tools'
import { createFreeSlotsTools } from '../features/calendar/free-slots-tool'
import { createWorkStoryTools } from '../features/work-stories/tools'
import type { WorkStoryOfferProviderFactory } from '../features/work-stories/offer-tool'
import { createTaskWaitTools } from '../features/ai-turns/task-wait-tools'
import { createJobReportTools, createJobStepTools } from '../features/ai-turns/job-report-tool'
import { createOutsideWorkTools } from '../features/ai-turns/outside-work-tools'
import { createWorkCombinationsTool } from '../features/work-combinations/tool'
import type { PathGuard } from '../features/ports'
import type { PrivateFolderGuards } from '../features/private-folders/guards'
import { notDownloadedFolders } from '../sync/not-downloaded'
import type { ExtraRecordTools, RecordToolProvider } from './tools'
import type { RecordTurnAccess } from './api'
import type { JobWriteArea } from '../../shared/ai-turn-steps/job'
import { DRIVE_OVERWRITE_CARD } from '../../shared/drive-overwrite'
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import type { WritingStyleKey } from '../../../shared/types/writing-style'
import type { TurnTools } from '../../shared/turn-tools'
import type { HeldOutsideWork } from '../../shared/ai-turn-steps/outside-work'
import { askProposalProvider } from './ask-proposal-tool'
import { handProposalProvider } from './hand-proposal-tool'
import { workProposalProvider } from './work-proposal-tool'
import { calendarEntryProvider } from './calendar-entry-tool'
import { paragraphProposalProvider } from './paragraph-proposal-tool'
import { reminderToolsProvider, type ReminderToolDeps } from '../features/reminders/tools'
import type { ParagraphRewrites } from '../features/plugins/paragraph-rewrites'

export interface RecordToolProviderDeps {
  /** Google Drive (google-drive.md): only where the app can show Google Picker. */
  drivePicking?: Pick<DrivePicking, 'pick'>
  paths?: PathGuard
  privateFolders: Pick<PrivateFolderGuards, 'readable'>
  /** A scheduled job's run held for this consultation: its `job_report` (main's claim); null for any other consultation. */
  jobReport?: (conversationId: string) => ((result: unknown) => Promise<string | null>) | null
  /** An `auto` job's run held for this consultation (クラウド実行 Level 2–3): its `job_step`; null otherwise. */
  jobStep?: (conversationId: string) => ((input: { meetingId: string; note: string }) => Promise<string | null>) | null
  /** A scheduled job's run held for this consultation: its write area (drive_put reads only from there); null otherwise. */
  jobWriteArea?: (conversationId: string) => JobWriteArea | null
  /** A set watch's run held for this consultation (4b-4 PR5): its `proposal_folder` and `job_report`; null otherwise. */
  jobSetTools?: (conversationId: string) => ExtraRecordTools | null
  /**
   * A scheduled job's run held for this consultation: the connector of its deliverable place outside (null: none); null when
   * the consultation is not a job run's.
   */
  jobDelivery?: (conversationId: string) => { connector: string | null } | null
  /** A correction (［AI に直してもらう］) held for a consultation: its `correction_report` (features/ai-turns/correction-runs.ts); null otherwise. */
  runTools?: (conversationId: string) => ExtraRecordTools | RecordToolProvider | null
  /** An outside work's run held for this consultation (outside-works.md): the work its two tools reach; null otherwise. */
  outsideWork?: (conversationId: string) => HeldOutsideWork | null
  /** Whether this consultation's record token is bound to an execution run (then drive_put reads only a job's area, else nothing). */
  runBound?: (companyId: string, conversationId: string) => boolean
  /**
   * 「返事の下書きを、わたしの書き方に合わせる」 (features/writing-style): the signed-in member's own summary for a thread's
   * key, handed beside the thread `inbox_read` reads; null when none or the member's check is off.
   */
  writingStyle?: (companyId: string) => ((key: WritingStyleKey | null | undefined) => string | null) | null
  /** A Drive put of a consultation made a new file (`DriveToolsDeps.onPutDone`): とまり records what it made. Absent: nobody. */
  driveMade?: (companyId: string, conversationId: string, put: { fileId: string; putId: string; fromPrivate: boolean }) => void
  /** 「段落の書き換え案」 (features/plugins/paragraph-rewrites.ts): a step's made file's paragraph, proposed as a card. Absent: none. */
  paragraphRewrites?: Pick<ParagraphRewrites, 'read' | 'propose'>
  /** 任せた催促 (features/reminders/tools.ts), read and shown in the member's own turns. Absent: neither tool. */
  reminders?: ReminderToolDeps
  /** 「仕事の説明」の small offer (features/work-stories/offer-tool.ts), made per turn by the composition root. Absent: none. */
  workStoryOffer?: WorkStoryOfferProviderFactory
}

/** The turn the tools are for: its company and the consultation's company folder. */
export interface RecordToolTurn {
  companyId: string
  companyRoot: string | null
  /** The consultation (a scheduled job's run gets its `job_report` only in its own). */
  conversationId?: string
  /** The やること the consultation is about now (read at each use; null without one). */
  topicTask?: () => string | null
  /** Puts one of the app's cards into the reply (app-card.ts; a Drive put waiting for 「上書きする」, google-drive.md). */
  onAppCard?: AppCardSink
  /** The consultation's folder is the member's own working folder (a company without the shared folder). */
  workingFolder?: boolean
  /** What this turn's tools leave out (a narrowed turn, `client/shared/turn-tools.ts`); absent = an ordinary consultation's. */
  tools?: Pick<TurnTools, 'drive' | 'actionsAtRequest'>
  /** Read tools only this turn gets, handed in by whoever narrowed it (とまり's: features/tomari/turn.ts); absent = none. */
  reads?: readonly RecordToolProvider[]
  /** The member is in this consultation now (never an unattended step or run, never a turn that only reads); absent = no. */
  memberPresent?: boolean
  /** No narrowing holds this conversation (とまり's own turn, a handed consultation and a held finishing are not ordinary). Absent = ordinary. */
  ordinary?: boolean
}

/** The same token seen as a read token: a provider then offers its reads only (the server still decides each call). */
function readOnlyAccess(access: RecordTurnAccess): RecordTurnAccess {
  return { scope: 'read', boundToRun: access.boundToRun, memberTurn: false, call: access.call.bind(access), close: () => access.close() }
}

export function recordToolProviders(deps: RecordToolProviderDeps, turn: RecordToolTurn): RecordToolProvider[] {
  const providers: RecordToolProvider[] = []
  const { drivePicking, paths } = deps
  // A scheduled job's run reaches Google Drive only when its grant puts into a Drive folder (jobs.md "A deliverable place
  // outside"): every other route of the run's token — the Drive status this provider asks first included — is refused
  // `NOT_IN_STEP`, and that refusal ends the run (jobs.md "Fail closed"; staging 2026-11-25: every set watch's turn was
  // stopped `job-ended` right as it started).
  const job = turn.conversationId ? deps.jobDelivery?.(turn.conversationId) ?? null : null
  // An outside work's run reaches its work's two routes only: no Drive (its status would be refused and end the run).
  const work = turn.conversationId ? deps.outsideWork?.(turn.conversationId) ?? null : null
  const jobAsksDrive = work === null && (job === null || job.connector === 'google')
  // Google Drive's tools (google-drive.md); each turn asks the server whether Drive is set up for the company.
  // A narrowed turn: no Drive (file work goes to an ordinary consultation).
  if (drivePicking && paths && jobAsksDrive && turn.tools?.drive !== false) {
    // A scheduled job's run: drive_put reads only from its own deliverable area (`<place>/.personal/<folder>/`), never
    // another company file (a prompt could otherwise send any file the member reads into the job's folder); no area → none.
    const area = turn.conversationId ? deps.jobWriteArea?.(turn.conversationId) ?? null : null
    // Fail closed: a run-bound token (or a held job run) whose area is not known reads nothing; only a consultation reads the company folder.
    const bound = !!turn.conversationId && (deps.runBound?.(turn.companyId, turn.conversationId) === true || (deps.jobReport?.(turn.conversationId) ?? null) !== null)
    const onlyUnder = area === null ? (bound ? null : undefined) : 'nowhere' in area ? null : `${area.place}/.personal/${area.folder}`
    providers.push((access, signal) => createDriveTools(access, {
      picking: drivePicking, companyId: turn.companyId, companyRoot: turn.companyRoot, topicTask: turn.topicTask,
      ...(deps.driveMade && turn.conversationId ? { onPutDone: (put: { fileId: string; putId: string; fromPrivate: boolean }) => deps.driveMade?.(turn.companyId, turn.conversationId!, put) } : {}),
      onOverwriteCard: turn.onAppCard ? card => turn.onAppCard?.(appCardPart(DRIVE_OVERWRITE_CARD, card)) : undefined, workingFolder: turn.workingFolder === true,
      local: { pathGuard: paths, notDownloaded: notDownloadedFolders, privateFolders: () => deps.privateFolders.readable(turn.companyId), onlyUnder },
    }, signal))
  }
  // Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // The member's own calendar, free / taken only (calendar.md "Free slots for the AI"): ACB's own tool, in every turn —
  // a consultation and the automatic 「AI の番」 alike (an unattended step still gets it only when the step names it).
  providers.push((access, signal) => Promise.resolve(createFreeSlotsTools(access, signal)))
  // Putting an event on their own calendar is the member's press on the 「予定の案」 card: offered only where they are.
  if (turn.onAppCard && turn.memberPresent) providers.push(calendarEntryProvider(turn.companyId, { onAppCard: turn.onAppCard }))
  // lane A ▲
  // lane B ▼
  // The inbox (来た連絡, inbox.md): read a message's thread on demand, record the judgement (B4).
  // Only while the company's 受信の振り分け・返事のお願い is on (「使う機能」; absent = an older server = on).
  // The member's own writing-style summary rides beside a thread read for a reply (features/writing-style).
  // Bound now, to the member this turn is for: another sign-in later gets nothing through it.
  const writingStyle = deps.writingStyle?.(turn.companyId) ?? undefined
  // A narrowed turn (turn-tools.ts `actionsAtRequest`): the inbox's reads only — its judgement and reply check end or complete
  // records, so its tools are made as for a read token.
  const inboxReadsOnly = turn.tools?.actionsAtRequest === false
  providers.push((access, signal, t) => (t && !t.features.inbox ? Promise.resolve(null)
    : createInboxTools(inboxReadsOnly ? readOnlyAccess(access) : access, signal, writingStyle)))
  // lane B ▲
  // lane C ▼
  // A task's wait that is over (ai-turns.md): the wait-over step's one read of its task.
  providers.push((access, signal) => createTaskWaitTools(access, signal))
  // lane C ▲
  // 「仕事の説明」. Only in a company that turned it on: `FEATURE_TOOLS.workStories` (shared/core/features.ts) keeps them out elsewhere.
  providers.push((access, signal) => Promise.resolve(createWorkStoryTools(access, signal)))
  // Its small offer is a card the member may press: only in an ordinary consultation they are in (never とまり's narrowed
  // turn here — とまり gets the same provider through its reads — never a handed one, never an unattended run).
  if (deps.workStoryOffer && turn.onAppCard && turn.memberPresent && turn.ordinary !== false) {
    providers.push(deps.workStoryOffer(turn.companyId, { conversationId: turn.conversationId ?? null, onAppCard: turn.onAppCard }))
  }
  // Examples of what the tools make together. Not in a run: its step already says what to do.
  providers.push(access => Promise.resolve(access.boundToRun === true ? null : createWorkCombinationsTool()))
  // The turn's own reads, handed in with its narrowing (features/chat/narrowed-turn.ts: とまり's and a handed consultation's
  // carry their 「頼む案」).
  if (turn.reads) providers.push(...turn.reads)
  // Any other consultation the member is in asks another person through the 「頼む案」 card too (とまり design D7, piece U4:
  // the server refuses the AI's create naming someone else, `AI_ASKS_BY_CARD`). Not in a run (「AI の番」, a job, a step):
  // nobody is there to press it.
  else if (turn.onAppCard) {
    const ask = askProposalProvider(turn.companyId, { conversationId: turn.conversationId ?? null, onAppCard: turn.onAppCard })
    providers.push((access, signal, t) => (access.boundToRun === true ? Promise.resolve(null) : ask(access, signal, t)))
  }
  // Handing a record to another member (担当を替える, 見てもらう …) is the member's press on the 「渡す案」 card (owner decision
  // 2026-12-01: the server refuses the AI's, `AI_HANDS_BY_CARD`); offered only in a turn the member started (the provider asks).
  if (turn.onAppCard) providers.push(handProposalProvider(turn.companyId, { conversationId: turn.conversationId ?? null, onAppCard: turn.onAppCard }))
  // A task cut out of the talk (「任せる案」, shared/core/works.ts): the member's ［任せる］ makes the one 任せた仕事; offered only in a turn
  // the member started (the provider asks).
  if (turn.onAppCard) providers.push(workProposalProvider(turn.companyId, { conversationId: turn.conversationId ?? null, onAppCard: turn.onAppCard }))
  // A paragraph of what a plugin's step made (提案書…): the AI proposes, the member's press on the card rewrites it (段10).
  if (turn.onAppCard && deps.paragraphRewrites) providers.push(paragraphProposalProvider(turn.companyId, deps.paragraphRewrites, { conversationId: turn.conversationId ?? null, onAppCard: turn.onAppCard }))
  // 任せた催促: read, or shown for the member to stop; only in a turn the member started (the provider asks).
  if (deps.reminders) providers.push(reminderToolsProvider(turn.companyId, deps.reminders, turn.onAppCard))
  // A scheduled job's run (jobs.md): its one report, only in the consultation main holds the run for.
  const report = turn.conversationId ? deps.jobReport?.(turn.conversationId) ?? null : null
  if (report) providers.push(() => Promise.resolve(createJobReportTools(report)))
  // A run's own one tool (［AI に直してもらう］'s report, a plugin step's `ask_person`), only in the consultation main holds it for.
  const ofRun = turn.conversationId ? deps.runTools?.(turn.conversationId) ?? null : null
  if (ofRun) providers.push(typeof ofRun === 'function' ? ofRun : () => Promise.resolve(ofRun))
  // An `auto` job's run (クラウド実行 Level 2–3): one meeting's note at a time, kept on ACB for whoever continues the run.
  const step = turn.conversationId ? deps.jobStep?.(turn.conversationId) ?? null : null
  if (step) providers.push(() => Promise.resolve(createJobStepTools(step)))
  // A set watch's run (4b-4 PR5): its folder and its judgement, only in the consultation main holds that run for.
  const setTools = turn.conversationId ? deps.jobSetTools?.(turn.conversationId) ?? null : null
  if (setTools) providers.push(() => Promise.resolve(setTools))
  // An outside work's run: its read, its one draft and its declared reads around it, bound to the work main holds for this consultation.
  if (work && work.companyId === turn.companyId) providers.push((access, signal) => Promise.resolve(createOutsideWorkTools(access, work.workId, work.inputs, signal, work.context)))
  return providers
}
