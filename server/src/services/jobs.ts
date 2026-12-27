/**
 * Scheduled jobs (自動の仕事, B 「実行を記録から分ける」 PR 3a, `.claude/rules/jobs.md`): definitions and
 * approval (PR 3a). The occurrences and the server's operation are services/job-occurrences.ts (PR 3b); a PC job's claim and the grant at every call are services/job-runs.ts (PR 5a).
 *
 * Who (owner decisions 2026-11-10, D3 / D4 / D5 / D8 / D10):
 * - owner / admin create, edit (a new version: the approved one stays as it was), approve, pause,
 *   resume and stop all jobs of the company (「自動の仕事をすべて止める」).
 * - The responsible person (責任者, `actingUser`: whom it runs as) sees only their own jobs, accepts a
 *   version in their own name, and may pause their own job and resume a pause they made. No delegate
 *   acts for them (D5). Anyone else: a job they are not responsible for does not exist (404).
 * - A version needs acceptance again only when its consent (who, what runs, where, the grant:
 *   `jobConsentCanonical`) differs from the one accepted.
 * - At approval (and acceptance, and an owner/admin's resume) the server checks again that the
 *   responsible person is a member now and may read every place the version names, and that a pinned
 *   Skill is still the company's as pinned (design memo §4-3). Refusals are codes and fixed sentences:
 *   never a place, a Skill's content or a name.
 * - The responsible person leaving the company, or losing what the approved version needs on a role
 *   change, pauses the job (`OWNER_LEFT` / `OWNER_RIGHTS_CHANGED`) and tells every owner / admin
 *   (notice `job_paused`), in the same transaction as the change.
 */
import { aiStopCovers, type AiStopPolicyLike } from '../../shared/core/agent-stop'
import {
  JOB_ACCEPT_SEPARATELY, JOB_ACTOR, JOB_NEEDS_NEWER_SCREEN, JOB_PLUGIN_STEP_SCHEMA, JOB_PROPOSAL_SCHEMA, JOB_SCHEMAS, JOB_SET_WATCH_SCHEMA, JOB_SYSTEM_PAUSE_REASONS, isJobId, isRecordTrigger, isSetTrigger, isStepEventTrigger, isTimeTrigger, storedJobDefinition, jobConsentCanonical, jobDefinitionCanonical, jobDefinitionPaths, jobDeliveryLabel, departmentSkillPath, jobPinnedDepartmentSkills, jobSetWatchOpened, newJobId, parseJobAcceptedPlace,
  parseJobDecisionFile, parseJobDefinition, type JobDefinition, type JobDeliveryPlace, type JobPauseReason,
} from '../../shared/core/jobs'
import type { JobList, JobOccurrenceView, JobState, JobVersionView, JobView, JobWaiting } from '../../shared/types/jobs'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { JobOccurrenceRow, JobPauseSnapshot, JobProposalRow, JobRow, JobVersionRow } from '../ports/jobs'
import type { MembershipRepository } from '../ports/memberships'
import type { AccountDirectory } from '../ports/accounts'
import type { AutomationList } from '../../shared/types/automations'
import { automationList, type AutomationStepFact } from './job-automations'
import type { Transactions } from '../ports/transactions'
import { hashCanonical } from '../lib/content-hash'
import { hasFullAccess, memberNow, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { recordReader, type RecordReader } from './record-access'
import { resolveAccess, type PermissionRepository } from '../../shared/core/permissions'
import { nextJobSlot } from '../../shared/core/job-schedule'
import { jobChainStopText } from '../../shared/core/job-words'
import { RECORD_ID_RE } from '../../shared/core/records'
import { companyNow } from './notifications'
import { createJobEvents, eventShown, recordTriggerProblems, shownSlot, type AiStepStates } from './job-events'
import { awaitsReviewDone, fieldsNow, setWatchSkillNames } from './job-set-watch'
import { isMeetingPerson } from './meeting-people'
import { currentTypes } from './record-index'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'

export const JOBS_FORBIDDEN = 'Only owners and admins can manage scheduled jobs'
/** A job's name for a responsible person who cannot read every place its newest version names. */
export const HIDDEN_JOB_NAME = '自動の仕事'
/** How many occurrences `GET /jobs/:jobId/occurrences` answers (newest first). */
export const OCCURRENCES_LISTED = 100
const NOT_FOUND = () => refuse('not-found', '自動の仕事が見つかりません。', { code: 'JOB_NOT_FOUND' })
const BAD_DEFINITION = (problems: string[]) => refuse('bad-request', '自動の仕事の内容に正しくないところがあります。', { code: 'BAD_JOB_DEFINITION', problems })
const BAD_BODY = (what: string) => refuse('bad-request', `Body must be ${what}`, { code: 'BAD_REQUEST' })
const VERSION_NOT_FOUND = () => refuse('not-found', 'その版はありません。', { code: 'JOB_VERSION_NOT_FOUND' })
const FINGERPRINT_CHANGED = () => refuse('conflict', '画面に出ていた内容と違います。読み直してから、もう一度ためしてください。', { code: 'JOB_VERSION_FINGERPRINT' })
const OWNER_NOT_MEMBER = () => refuse('conflict', '責任者がこの会社のメンバーではありません。責任者を決め直してください。', { code: 'JOB_OWNER_NOT_MEMBER' })
const GRANT_EXCEEDS = () => refuse('conflict', '責任者の今の権限では、この仕事の範囲に足りません。範囲か責任者を見直してください。', { code: 'JOB_GRANT_EXCEEDS' })
const SKILL_MISSING = () => refuse('conflict', '会社のスキルが見つかりません。.claude/skills/ に置いて同期してから、もう一度ためしてください。', { code: 'JOB_SKILL_MISSING' })
const SKILL_NOT_HERE = () => refuse('conflict', 'この会社は全社フォルダを使っていないため、手順には「会社の Skill」に公開された Skill を選んでください。', { code: 'JOB_SKILL_NOT_HERE' })
const SHELF_NOT_HERE = () => refuse('conflict', 'この会社は全社フォルダを使っているため、手順には全社フォルダの .claude/skills/ にある Skill を選んでください。', { code: 'JOB_SKILL_NOT_HERE' })
const SHELF_SKILL_MISSING = () => refuse('conflict', '手順の Skill が「会社の Skill」に見つかりません。公開されているか確かめてから、もう一度ためしてください。', { code: 'JOB_SKILL_MISSING' })
const SKILL_CHANGED = () => refuse('conflict', '手順のスキルが、この版を作ったあとに変わりました。新しい版を作ってから承認してください。', { code: 'JOB_SKILL_CHANGED' })
const NOT_RESPONSIBLE = () => refuse('forbidden', 'この自動の仕事を止められるのは、承認された版の責任者か管理者だけです。', { code: 'JOB_NOT_RESPONSIBLE' })
const PAUSED_BY_OTHER = () => refuse('forbidden', '止めた本人か管理者だけが、この自動の仕事を再開できます。', { code: 'JOB_PAUSED_BY_OTHER' })
/** A resume whose pause changed while it checked the Skill (another stop, another approved version): nothing written. */
const PAUSE_CHANGED = () => refuse('conflict', '再開の確認をしている間に、この自動の仕事がほかの理由で止められたか、内容が変わりました。画面を読み直して確かめてから、もう一度押してください。', { code: 'JOB_PAUSE_CHANGED' })
const samePause = (job: JobRow, from: JobPauseSnapshot) => job.pausedReason === from.pausedReason && job.pausedBy === from.pausedBy
  && job.pausedAt === from.pausedAt && job.approvedVersion === from.approvedVersion
const STEP_PERSON_OUTSIDE = () => refuse('conflict', 'この人は、この業務の記録を見られないため、手順を任せられません。見られる人を確かめてください。', { code: 'JOB_STEP_PERSON_OUTSIDE' })
const RETIRED = () => refuse('conflict', 'この自動の仕事はもう使われていません。', { code: 'JOB_RETIRED' })
const PLACE_NEEDED = () => refuse('conflict', 'この自動の仕事は、できたものを置く先を責任者が受け取るときに選びます。アプリを新しくしてから、「設定」→「AI」→「自分の自動の仕事」の「置き先を選んで引き受ける」で選んでください。', { code: 'JOB_PLACE_NEEDED' })
const PLACE_NOT_USABLE = () => refuse('conflict', '選んだ置き先を使えません（選んでから時間がたったか、消されました）。もう一度選んでください。', { code: 'JOB_PLACE_NOT_USABLE' })
/** A version of a shape this server build does not know (a newer build wrote it): never approved, accepted or resumed here. */
const SCHEMA_UNKNOWN = () => refuse('conflict', 'この自動の仕事は新しい版のサーバーで作られたため、このサーバーでは扱えません。', { code: 'JOB_SCHEMA_UNKNOWN' })
/** A version of a shape the calling screen did not say it can read (`JOB_SCHEMAS_HEADER`): never approved, accepted or edited from it. */
const NEEDS_NEWER_SCREEN = () => refuse('conflict', `${JOB_NEEDS_NEWER_SCREEN}。`, { code: 'JOB_NEEDS_NEWER_SCREEN' })
/** An event trigger without its narrowing (owner decision 2026-11-18): refused in plain words. */
const NEEDS_NARROWING = () => refuse('bad-request', '出来事で動く自動の仕事には、見張るやること（1件）を選んでください。すべてのやることを見張ることはできません。', { code: 'BAD_JOB_DEFINITION', problems: ['trigger.startRecord.REQUIRED'] })
/** A record trigger the company's types, its business plugins or the start record do not allow (stage 4a); codes only, never a name. */
const TRIGGER_NOT_ALLOWED = (problems: string[]) => refuse('conflict', 'きっかけにした出来事は、いまの会社の設定では使えません（「AI の番」の状態か、最初のやることが見つからないなど）。選び直してください。', { code: 'JOB_TRIGGER_NOT_ALLOWED', problems })
const NOT_RESPONSIBLE_TO_REWATCH = () => refuse('forbidden', '見張るやることを選び直せるのは、この仕事の責任者だけです。', { code: 'JOB_NOT_RESPONSIBLE' })
const DRAFT_WAITING = () => refuse('conflict', '管理者が内容を直している途中のため、いまは選び直せません。管理者に確かめてください。', { code: 'JOB_DRAFT_WAITING' })
const ACCEPT_BEFORE_REWATCH = () => refuse('conflict', 'この仕事の新しい内容をまだ引き受けていません。先に内容を確かめて［引き受ける］を押してから、見張るやることを選び直してください。', { code: 'JOB_NOT_ACCEPTED' })
/**
 * An acceptance from a screen whose 「受け取る」 is not its own press (an admin console from before the split, which
 * accepted with the approval's press; owner decision 2026-11-18): approving never consents for oneself; the approval stays.
 */
const ACCEPT_SEPARATELY = () => refuse('conflict', `${JOB_ACCEPT_SEPARATELY}。`, { code: 'JOB_ACCEPT_SEPARATELY' })
/**
 * Member proposals (jobs.md "Member proposals"): a schema-4 job comes only from a member's submitted candidate; every
 * version of it stays schema 4 and no other job takes schema 4; once withdrawn or returned it is never edited or approved;
 * an edit names the version it was made from and an approval the newest version with its fingerprint.
 */
const PROPOSAL_ONLY = () => refuse('conflict', '社員の案から生まれる形の自動の仕事は、社員が「AIへの相談」から出した案からだけ作られます。', { code: 'JOB_PROPOSAL_ONLY' })
/** Schema 7 (a business plugin's step started by `when:`) is made by the server from the installed plugin, never written by a screen. */
const STEP_SERVER_ONLY = () => refuse('conflict', '業務の手順を時刻で動かす仕事は、業務の手順から作られます。この画面では作ったり直したりできません。', { code: 'JOB_STEP_SERVER_ONLY' })
const PROPOSAL_SCHEMA = () => refuse('conflict', '社員の案から生まれた自動の仕事は、案の形のまま直してください（画面を新しくしてください）。', { code: 'JOB_PROPOSAL_SCHEMA' })
const PROPOSAL_CLOSED = () => refuse('conflict', 'この案は取り下げられたか差し戻されたため、直したり承認したりできません。', { code: 'JOB_PROPOSAL_CLOSED' })
const RESPONSIBLE_FIXED = () => refuse('conflict', '社員の案から生まれた自動の仕事は、責任者を変えられません（案を出した人のままです）。ほかの人に任せるときは、新しく自動の仕事を作ってください。', { code: 'JOB_PROPOSAL_RESPONSIBLE_FIXED' })
const NOT_LATEST = () => refuse('conflict', 'この仕事は、画面を開いたあとにほかの人が直しました。読み直してから、もう一度ためしてください。', { code: 'JOB_VERSION_NOT_LATEST' })
const isClosed = (p: JobProposalRow | null) => p !== null && (p.state === 'withdrawn' || p.state === 'returned')
const NOT_EVENT_JOB = () => refuse('conflict', 'この自動の仕事は、出来事で動く仕事ではありません。', { code: 'JOB_NOT_EVENT' })
/**
 * The set watch (schema 5, 4b-4 PR1, jobs.md "The set watch (schema 5)"). A stored version whose combination is not opened
 * (any more) in `JOB_SET_WATCH_OPENED` is never approved, accepted or resumed; one per responsible person; never beside a
 * business plugin step set to run the same Skill (§3 ④); a department Skill must exist and declare its reasons.
 */
const SET_WATCH_NOT_OPENED = () => refuse('conflict', 'この自動の仕事の条件は、いまのサーバーで使える組み合わせではないため、承認・受け取り・再開できません。', { code: 'JOB_SET_WATCH_NOT_OPENED' })
const SET_WATCH_ONE_PER_PERSON = () => refuse('conflict', 'この責任者には、同じ形（これから来る、条件に合うもの全部）の自動の仕事がもう動いています。1人に1つだけです。先にそちらを止めてください。', { code: 'JOB_SET_WATCH_ONE_PER_PERSON' })
const SET_WATCH_STEP_SKILL = () => refuse('conflict', '業務プラグインの手順が、この仕事と同じ Skill を使う設定になっています。手順の Skill の設定を外してから、もう一度ためしてください。', { code: 'JOB_SET_WATCH_STEP_SKILL' })
const DEPARTMENT_SKILL_MISSING = () => refuse('conflict', '部署の Skill が見つかりません。部署のフォルダの .claude/skills/ に置いて同期してから、もう一度ためしてください。', { code: 'JOB_SKILL_MISSING' })
const DECISION_MISSING = () => refuse('conflict', '手順の Skill に、判断の理由の一覧（decision.json）が無いか、書き方が正しくありません。Skill を直して同期してから、もう一度ためしてください。', { code: 'JOB_SKILL_DECISION_MISSING' })
/** What a client reads when it names no schemas (every screen before stage 4-0). */
const SCHEMA_1_ONLY: readonly number[] = [1]

export interface JobServiceDeps {
  companyData: CompanyDataSource
  memberships: MembershipRepository
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  /** The git tree id of a company Skill now (`.claude/skills/<name>`), or null (none, or no shared folder). */
  skillTree: (companyId: string, name: string) => Promise<string | null>
  /**
   * A department's Skill now (`<place>/.claude/skills/<name>` on the shared branch, a set watch's: jobs.md "The set watch
   * (schema 5)"): its tree id and its `decision.json` text (null: none); null when there is no such Skill (or no shared folder).
   * Absent → every department Skill is missing.
   */
  departmentSkill?: (companyId: string, place: string, name: string) => Promise<{ tree: string; decision: string | null } | null>
  /** Has the company the shared company folder? Without it a Skill is pinned from the Skill shelf (`shelfSkill`). */
  hasCompanyFolder: (companyId: string) => boolean
  /**
   * A Skill of the Skill shelf as `who` reads it (services/plugins/skill-shelf.ts `jobSkill`): null when there is no
   * such Skill (or the company has the shared folder); `readable` false when it is at a place `who` does not
   * read. Absent → no shelf (every shelf Skill is missing).
   */
  shelfSkill?: (who: Member, itemId: string, version?: string) => { name: string; current: string | null; kept: boolean; readable: boolean } | null
  /** Tell these members their notices changed (the push signal, kind + version only). Absent → nothing. */
  noticesChanged?: (companyId: string, userIds: string[]) => void
  /**
   * The occurrences' side of a pause or the company's stop (services/job-occurrences.ts, jobs.md "Held"), in
   * the change's transaction: when it begins, `due` ones are held; when it ends, a slot that passed meanwhile
   * is written held. `jobId` null: every job of the company. Absent → nothing (3a's tests).
   */
  occurrenceHolds?: {
    holdDue(companyId: string, jobId: string | null, code: 'JOB_PAUSED' | 'COMPANY_STOPPED' | 'JOB_VERSION_CHANGED'): void
    holdPassedSlot(companyId: string, jobId: string | null, code: 'JOB_PAUSED' | 'COMPANY_STOPPED'): void
  }
  /** The company's zone and days off, for a view's `nextSlot` (the clock's own: job-occurrences.ts). Absent → no `nextSlot`. */
  timeZoneOf?: (companyId: string) => string
  holidaysOf?: (companyId: string) => string[]
  /**
   * A deliverable place outside (jobs.md "A deliverable place outside"): the member's own live place of that
   * connector and kind with this `ref` — a Drive folder they picked, while the pick lasts — with its name and
   * when the pick ends; null when it is not one (never picked by them, expired, another member's). The
   * connector answers (composition): the core never names one. Absent → no place is ever usable.
   */
  places?: { live(companyId: string, userId: string, place: JobDeliveryPlace): { name: string; expiresAt: string } | null }
  /**
   * 「もう一度」 (B PR 5b, services/job-retry.ts `viewFor`): what an occurrence view adds for this member — how often it was
   * sent back, by whom, whether the button works now and why not, what is unknown — only what their rights cover (an
   * owner / admin; since stage 4b-1 an event PC occurrence's responsible person, D11). Bound late. Absent → nothing.
   */
  occurrenceRetry?: (member: Member, occ: JobOccurrenceRow) => Partial<JobOccurrenceView>
  /** The definition schemas this server reads (jobs.md "Shapes this build does not know"). Absent → `JOB_SCHEMAS`; tests name a newer one. */
  knownSchemas?: readonly number[]
  /** Event-triggered jobs (stage 4a): a business plugin step's states that run as 「AI の番」 (never a trigger's, ⑧). Absent → none. */
  aiStepStates?: AiStepStates
  /**
   * 「自動の仕事」's 準備の答え (PR 4): the business plugins' triggered steps with their live jobs and whether each step's gate lets
   * it run now (services/plugins/plugin-step-jobs.ts `automationSteps`). Bound late. Absent → no steps.
   */
  automationSteps?: (companyId: string) => AutomationStepFact[]
  /** Display names for the 準備の答え's words (a company member's only; never an email). Absent → none. */
  accounts?: Pick<AccountDirectory, 'byIds'>
  /**
   * The AI's emergency stop in force for a member (agent-stops.ts `policyFor`), for the 準備の答え: asked with the run's own
   * judgement (`unattended-run`). Absent → never stopped here (the claim still refuses).
   */
  aiStops?: (member: Pick<Member, 'companyId' | 'userId'>) => AiStopPolicyLike
}

/**
 * An occurrence as `GET /jobs/:jobId/occurrences` answers it to anyone who sees the job: slots, states and codes only.
 * An event occurrence (stage 4a) says `kind: 'event'` and its event's time as the slot — never its delivery number, its
 * record or anything of it (and it reaches only someone who reads that record: `eventShown`).
 */
export function occurrenceView(o: JobOccurrenceRow): JobOccurrenceView {
  return {
    id: o.id, jobVersion: o.jobVersion, dueSlot: shownSlot(o), timeZone: o.timeZone, dueAt: o.dueAt, expiresAt: o.expiresAt,
    state: o.state, outcomeCode: o.outcomeCode, ran: o.runId !== null, updatedAt: o.updatedAt,
    ...(o.eventSeq !== null && o.eventSeq !== undefined ? { kind: 'event' as const } : {}),
  }
}

/**
 * How many of a job's event records (newest first) a look checks the viewer reads (stage 4a). Event occurrences of older
 * records are left out (fails closed). The work is the same whatever the viewer may read: never a measure of what is hidden.
 */
export const EVENT_RECORDS_CHECKED = 2000

const sha256 = hashCanonical

/** A new version's row: the canonical definition, its fingerprints (the whole, and the consent's part), who and when. */
export function versionRow(jobId: string, version: number, definition: JobDefinition, canonical: string, by: string, at: string): JobVersionRow {
  return {
    jobId, version, schema: definition.schema, definition: canonical, fingerprint: sha256(canonical),
    consentFingerprint: sha256(jobConsentCanonical(definition)), actingUserId: definition.actingUser, createdBy: by, createdAt: at,
    approvedBy: null, approvedAt: null, acceptedBy: null, acceptedAt: null,
  }
}
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function createJobService(deps: JobServiceDeps) {
  const { companyData, memberships, transactions, clock, ids } = deps
  const jobsOf = (companyId: string) => companyData.forCompany(companyId).jobs
  /** The membership now: a job acts for its responsible person only as their membership says (「仕事の代理」, `memberNow`). */
  const roleOfNow = (companyId: string, userId: string) => memberships.roleOf(companyId, userId)

  const known = deps.knownSchemas ?? JOB_SCHEMAS
  // Event-triggered jobs' own rules where this service moves a cursor (an acceptance): job-events.ts.
  const events = createJobEvents({
    transactions, clock, ids, roleOf: (companyId, userId) => memberships.roleOf(companyId, userId),
    timeZoneOf: deps.timeZoneOf ?? (() => DEFAULT_COMPANY_TIME_ZONE), aiStepStates: deps.aiStepStates,
  })
  /** The stored definition, or null when this server does not know its shape (never read as if it did). */
  const definitionOf = (v: JobVersionRow): JobDefinition | null => storedJobDefinition(v, known)
  /** The definition as a client that reads `reads` may get it: null when either this server or that client does not know its shape. */
  const shownTo = (v: JobVersionRow, reads: readonly number[]): JobDefinition | null => (reads.includes(v.schema) ? definitionOf(v) : null)

  /**
   * May `acting` read every place the definition names, now? A Skill pinned from the shelf
   * names its place too (B PR 5a): one at a place they do not read counts as a place they cannot read (a
   * Skill gone from the shelf is the Skill check's, `skillPinned`).
   */
  function readsAll(handle: CompanyData, acting: Member, definition: JobDefinition | null): boolean {
    // A shape this server does not know names places it cannot list: never "reads all" (fails closed).
    if (definition === null) return false
    const reader = recordReader(acting, handle.scopes.listWithRules())
    if (!jobDefinitionPaths(definition).every(p => reader.file(p))) return false
    const procedure = definition.run.kind === 'procedure' ? definition.run.procedure : null
    if (procedure?.source !== 'shelf_skill') return true
    return deps.shelfSkill?.(acting, procedure.item)?.readable !== false
  }

  /**
   * Stage 4a: may `member` see a version naming a start record (`trigger.startRecord`)? Only while they read it now —
   * owners and admins too: a record id they cannot read is not theirs to learn (⑥). Any other version: yes.
   */
  function readsStart(handle: CompanyData, member: Member, definition: JobDefinition | null): boolean {
    const start = definition && isRecordTrigger(definition.trigger) ? definition.trigger.startRecord : undefined
    return start === undefined || eventShown(handle, member, { eventRecordId: start })
  }

  /**
   * May `member` be told a version's fingerprints (the view's own rule, `view`)? Not for a shape this server does not know,
   * nor for a version hidden from them (a place they cannot read; a start record they cannot read). Where they may not,
   * approve and accept never compare a fingerprint they send (stage 4b-0.5, independent review): the answer would say
   * whether a guess was the hidden sha256.
   */
  function fingerprintShown(member: Member, handle: CompanyData, definition: JobDefinition | null): boolean {
    return definition !== null && (hasFullAccess(member.role) || readsAll(handle, member, definition)) && readsStart(handle, member, definition)
  }

  /** The company's own checks of a record trigger (job-events.ts): who must read its start record — `who` and the responsible person. */
  function triggerProblems(handle: CompanyData, definition: JobDefinition, who: Member | null): string[] {
    if (!isRecordTrigger(definition.trigger)) return []
    const acting = memberNow(roleOfNow, handle.companyId, definition.actingUser)
    const readers: Member[] = [...(who ? [who] : []), ...(acting !== null ? [acting] : [])]
    return recordTriggerProblems(handle, deps.aiStepStates, definition.trigger, readers)
  }

  /**
   * An event job's stopped chain as the viewer may read it (owner decision ①, D7 = A), computed when read; null while it
   * goes on. Every stop is record-side (it happened because the watched record reached the watched state), so it is
   * there only for someone who reads that record now — its cause in full, with the record's title — and for the approved
   * version's responsible person, who must choose the next watched やること (the owner-approved exception to ⑥): when
   * they do not read it now, only 「見張っていたやることの都合で止まりました」. For anyone else null, exactly as a chain that
   * goes on (an owner / admin who does not read an owner-only やること included). Nothing for a job that is not an event job.
   */
  function chainOf(member: Member, handle: CompanyData, job: JobRow, reader: RecordReader): Pick<JobView, 'chainStopped'> {
    const stop = handle.jobs.eventCursor(job.id)?.chainStop ?? null
    const approved = job.approvedVersion === null ? null : handle.jobs.version(job.id, job.approvedVersion)
    const definition = approved ? definitionOf(approved) : null
    if (!approved || !definition || !isRecordTrigger(definition.trigger)) return {}
    if (!stop) return { chainStopped: null }
    const row = handle.records.byIds([stop.record])[0]
    const title = row && row.removedAt === null && reader.record(row) ? row.title : null
    if (title === null && approved.actingUserId !== member.userId) return { chainStopped: null }
    return { chainStopped: { why: jobChainStopText(stop.code, { runsPerDay: definition.grant.limits.runsPerDay, record: title }) } }
  }

  /** The member's record reader for one request (the company's rules read once). */
  const readerOf = (member: Member, handle: CompanyData): RecordReader => recordReader(member, handle.scopes.listWithRules())

  /**
   * The viewer's newest occurrences of the job, newest first, at most `limit`: an event one they may not see is not
   * there (⑥). The job's event records (at most `EVENT_RECORDS_CHECKED`, newest first) are read in one batch and checked
   * with one reader, then SQL leaves the others out **before** the limit: what someone else's record made never pushes a
   * visible one out (or in), and the work does not depend on how many are hidden.
   */
  function shownOccurrences(member: Member, handle: CompanyData, jobId: string, limit: number, reader: RecordReader = readerOf(member, handle)): JobOccurrenceRow[] {
    const records = handle.jobs.eventRecordsOf(jobId, EVENT_RECORDS_CHECKED)
    const ids = records.map(r => r.recordId)
    const readable = new Set(ids.length === 0 ? [] : handle.records.byIds(ids).filter(r => r.removedAt === null && reader.record(r)).map(r => r.id))
    // A set watch's (4b-4 PR2): only while the viewer is also one of its meeting's people and reads that meeting (§2-5) — left
    // out here, before the limit, as the rest.
    const meetings = [...new Set(records.flatMap(r => (r.meetingId && readable.has(r.recordId) ? [r.meetingId] : [])))]
    // A plugin step's (schema 7, started by a meeting's minutes): whoever reads the meeting, as `eventShown` (independent review L3).
    const job = handle.jobs.find(jobId)
    const stepJob = !!job && handle.jobs.version(jobId, job.latestVersion)?.schema === JOB_PLUGIN_STEP_SCHEMA
    const attended = new Set(meetings.length === 0 ? [] : handle.records.byIds(meetings)
      .filter(m => m.removedAt === null && m.type === 'meeting' && reader.record(m) && (stepJob || isMeetingPerson(m, fieldsNow(handle, m.id).fields, member.userId))).map(m => m.id))
    const shown = records.filter(r => readable.has(r.recordId) && (r.meetingId === null || attended.has(r.meetingId))).map(r => r.recordId)
    return handle.jobs.occurrencesOf(jobId, shown, limit)
  }

  /**
   * Does what the version names fit the person's rights now (design memo §4-3)? They read every place
   * it names, and may write where its deliverables go (`writes.place`).
   */
  function fitsRights(handle: CompanyData, acting: Member, definition: JobDefinition | null): boolean {
    if (definition === null || !readsAll(handle, acting, definition)) return false
    if (definition.grant.writes.area !== 'deliverable') return true
    const scopes = handle.scopes.listWithRules()
    const perms: PermissionRepository = { getMemberRole: () => acting.role, listScopes: () => scopes }
    return resolveAccess(handle.companyId, acting.userId, definition.grant.writes.place, perms).write
  }

  /** The responsible person is a member and the version fits their rights now (design memo §4-3). */
  function withinRights(handle: CompanyData, definition: JobDefinition | null): Outcome<void> {
    if (definition === null) return SCHEMA_UNKNOWN()
    const acting = memberNow(roleOfNow, handle.companyId, definition.actingUser)
    if (acting === null) return OWNER_NOT_MEMBER()
    if (!fitsRights(handle, acting, definition)) return GRANT_EXCEEDS()
    return ok(undefined)
  }

  async function skillPinned(companyId: string, definition: JobDefinition): Promise<Outcome<void>> {
    if (definition.run.kind !== 'procedure') return ok(undefined)
    const procedure = definition.run.procedure
    if (procedure.source === 'department_skill') {
      // A set watch (schema 5): the Skill it runs and every Skill it reads, each still at its pinned tree (a changed Skill is
      // a new version to approve and accept, O5 — the decision.json is inside the tree, so its reasons are pinned with it).
      if (!deps.hasCompanyFolder(companyId)) return SKILL_NOT_HERE()
      // As the responsible person reads them (as for a shelf Skill): a Skill at a place they do not read is not there for
      // them — one answer whether it changed or not, so the answer never tells them about a Skill they cannot read.
      const acting = memberNow(roleOfNow, companyId, definition.actingUser)
      const reader = acting === null ? null : recordReader(acting, companyData.forCompany(companyId).scopes.listWithRules())
      for (const pin of jobPinnedDepartmentSkills(definition)) {
        if (!reader?.file(departmentSkillPath(pin))) return DEPARTMENT_SKILL_MISSING()
        const found = await deps.departmentSkill?.(companyId, pin.place, pin.skill)
        if (!found) return DEPARTMENT_SKILL_MISSING()
        if (found.tree !== pin.fingerprint) return SKILL_CHANGED()
      }
      return ok(undefined)
    }
    if (procedure.source === 'shelf_skill') {
      if (deps.hasCompanyFolder(companyId)) return SHELF_NOT_HERE()
      // As the responsible person reads it: a Skill at a place they do not read is not there for them.
      const acting = memberNow(roleOfNow, companyId, definition.actingUser)
      const found = acting === null ? null : deps.shelfSkill?.(acting, procedure.item)
      if (!found || !found.readable || found.current === null) return SHELF_SKILL_MISSING()
      return found.current === procedure.fingerprint ? ok(undefined) : SKILL_CHANGED()
    }
    if (!deps.hasCompanyFolder(companyId)) return SKILL_NOT_HERE()
    const tree = await deps.skillTree(companyId, procedure.skill)
    if (tree === null) return SKILL_MISSING()
    return tree === procedure.fingerprint ? ok(undefined) : SKILL_CHANGED()
  }

  /**
   * A set watch's own rules (schema 5, owner memo 「4b-4」 §2-1 / §2-4 / §3 ④), asked inside the write's transaction of an
   * approval, an acceptance and a resume; any other schema passes. Its combination is still one the core opened (a stored
   * version is never parsed again, so a line taken out of `JOB_SET_WATCH_OPENED` must stop it here); no other active job of
   * this shape names the same responsible person (one per person: one meeting never runs twice, nor the day's limit
   * twice); and no business plugin step is set to run one of its Skills now (the company runs it one way only).
   */
  function setWatchRefusal(handle: CompanyData, jobId: string, definition: JobDefinition): Outcome<void> {
    if (definition.schema !== JOB_SET_WATCH_SCHEMA) return ok(undefined)
    if (!isSetTrigger(definition.trigger) || !jobSetWatchOpened(definition.trigger)) return SET_WATCH_NOT_OPENED()
    if (handle.jobs.activeApprovedOf(JOB_SET_WATCH_SCHEMA, definition.actingUser).some(id => id !== jobId)) return SET_WATCH_ONE_PER_PERSON()
    if (handle.pluginSteps.stepsWithSkill(setWatchSkillNames(definition)).length > 0) return SET_WATCH_STEP_SKILL()
    return ok(undefined)
  }

  /** The responsible person: of the approved version once there is one, else of the newest. */
  function responsibleOf(handle: CompanyData, job: JobRow): string {
    if (job.approvedVersion === null) return job.actingUserId
    return handle.jobs.version(job.id, job.approvedVersion)?.actingUserId ?? job.actingUserId
  }
  /** Is the member named by the job (its newest or approved version)? They see it (a draft naming them is theirs to read). */
  function isResponsible(handle: CompanyData, job: JobRow, userId: string): boolean {
    return job.actingUserId === userId || responsibleOf(handle, job) === userId
  }
  /** Does the member control the job (pause / resume)? Only the approved version's responsible person — never someone a draft names. */
  /**
   * Whether `member` may lift the job's pause (`resume`; 「自動の仕事」's 準備の答え asks the same): an owner / admin, or a
   * pause the member made themselves while they are still the approved version's responsible person (someone a later draft
   * names may see the job, not lift another's pause).
   */
  function mayResume(handle: CompanyData, job: JobRow, member: Pick<Member, 'userId' | 'role'>): boolean {
    return hasFullAccess(member.role) || (job.pausedReason === 'BY_RESPONSIBLE' && job.pausedBy === member.userId && controls(handle, job, member.userId))
  }

  function controls(handle: CompanyData, job: JobRow, userId: string): boolean {
    return responsibleOf(handle, job) === userId
  }

  /** The job as the member may see it; null = it does not exist for them. */
  function visibleJob(member: Member, jobId: unknown): { handle: CompanyData; job: JobRow } | null {
    if (!isJobId(jobId)) return null
    const handle = companyData.forCompany(member.companyId)
    const job = handle.jobs.find(jobId)
    if (!job) return null
    if (!hasFullAccess(member.role) && !isResponsible(handle, job, member.userId)) return null
    return { handle, job }
  }

  function consentAccepted(handle: CompanyData, job: JobRow): boolean {
    if (job.approvedVersion === null || job.acceptedConsent === null) return false
    const approved = handle.jobs.version(job.id, job.approvedVersion)
    return approved !== null && approved.consentFingerprint === job.acceptedConsent
  }

  function waitingOf(handle: CompanyData, job: JobRow, stopped: boolean): JobWaiting {
    if (job.state === 'paused' || job.state === 'retired') return 'PAUSED'
    if (stopped) return 'COMPANY_STOPPED'
    if (job.approvedVersion === null) return 'NOT_APPROVED'
    if (!consentAccepted(handle, job)) return 'NOT_ACCEPTED'
    return null
  }

  /**
   * When it runs, for the screens (PR 4): the approved version's trigger (else the newest's) — a trigger
   * names no place, so it is answered with the job —, the approved trigger's next slot, the newest occurrence.
   */
  function whenOf(member: Member, handle: CompanyData, job: JobRow, reads: readonly number[], reader: RecordReader): Pick<JobView, 'trigger' | 'placement' | 'nextSlot' | 'lastOccurrence' | 'needsUpdate'> {
    const approved = job.approvedVersion === null ? null : handle.jobs.version(job.id, job.approvedVersion)
    const shown = approved ?? handle.jobs.version(job.id, job.latestVersion)
    // A shape the client (or this server) does not read: no trigger at all — an older screen would read it as a
    // time of day (`trigger.at`) and fail — and `needsUpdate` for the screens that know the word.
    const definition = shown ? shownTo(shown, reads) : null
    let nextSlot: string | null = null
    // An event job has no next slot (stage 4a): its occurrences come when something happens.
    if (approved && definition && isTimeTrigger(definition.trigger) && job.state !== 'retired' && deps.timeZoneOf && deps.holidaysOf) {
      nextSlot = nextJobSlot(definition.trigger, companyNow(clock.nowMs(), deps.timeZoneOf(handle.companyId)), deps.holidaysOf(handle.companyId))
    }
    // The newest the viewer may see (⑥): what someone else's record made is not there for them.
    const last = shownOccurrences(member, handle, job.id, 1, reader)[0] ?? null
    // A start record the viewer cannot read is not named to them (⑥): no trigger at all then, as for a hidden definition.
    const triggerShown = definition !== null && readsStart(handle, member, definition)
    return {
      ...(definition && triggerShown ? { trigger: definition.trigger, placement: definition.placement } : {}),
      ...(shown && !definition ? { needsUpdate: true as const } : {}),
      nextSlot,
      lastOccurrence: last ? { dueSlot: shownSlot(last), state: last.state, outcomeCode: last.outcomeCode, ...(last.eventSeq != null ? { kind: 'event' as const } : {}) } : null,
    }
  }

  /**
   * What the screens need to know without reading a definition (PR 4; ids, booleans and a name only — never a
   * place): the approved version's responsible person and its name (`HIDDEN_JOB_NAME` over that version's own
   * places), whether the newest version's consent is the accepted one (approving it would run without a new
   * acceptance), and the caller's own relation by the API's own rules.
   */
  function forViewer(member: Member, handle: CompanyData, job: JobRow): Pick<JobView, 'approved' | 'latestConsentAccepted' | 'you'> {
    const approved = job.approvedVersion === null ? null : handle.jobs.version(job.id, job.approvedVersion)
    const latest = handle.jobs.version(job.id, job.latestVersion)
    let approvedView: JobView['approved'] = null
    if (approved) {
      const definition = definitionOf(approved)
      // Never more than the job's own name shows (the newest version's places, `nameFor`): the places of both versions.
      const nameShown = hasFullAccess(member.role)
        || (readsAll(handle, member, definition) && latest !== null && readsAll(handle, member, definitionOf(latest)))
      // A shape this server does not know: its name is the job's (owners / admins), else the neutral one.
      approvedView = { responsibleUserId: approved.actingUserId, name: !nameShown ? HIDDEN_JOB_NAME : definition ? definition.name : job.name }
    }
    const accepted = consentAccepted(handle, job)
    return {
      approved: approvedView,
      latestConsentAccepted: latest !== null && job.acceptedConsent !== null && latest.consentFingerprint === job.acceptedConsent,
      you: {
        named: isResponsible(handle, job, member.userId),
        controls: approved !== null && controls(handle, job, member.userId),
        mustAccept: approved !== null && approved.actingUserId === member.userId && !accepted && job.state !== 'retired',
      },
    }
  }

  /** The job's name for the member: the newest version's, or 「自動の仕事」 for a non-admin who cannot read every place it names. */
  function nameFor(member: Member, handle: CompanyData, job: JobRow): string {
    if (hasFullAccess(member.role)) return job.name
    const latest = handle.jobs.version(job.id, job.latestVersion)
    return latest !== null && readsAll(handle, member, definitionOf(latest)) ? job.name : HIDDEN_JOB_NAME
  }

  /** What the fields a step's site reads name are called now (a definition holds their machine names). */
  function siteFieldNames(handle: CompanyData, d: JobDefinition | null): { fieldNames?: Record<string, string> } {
    if (d?.run.kind !== 'plugin_step' || !d.run.siteReads) return {}
    const types = currentTypes(handle.records)
    const fieldNames: Record<string, string> = {}
    for (const r of d.run.siteReads) for (const field of [...Object.values(r.takes), ...Object.values(r.gives ?? {})]) {
      const label = types.get(r.record)?.definition.fields[field]?.label
      if (label) fieldNames[`${r.record}.${field}`] = label
    }
    return { fieldNames }
  }

  function view(member: Member, handle: CompanyData, job: JobRow, withVersions: boolean, reads: readonly number[] = SCHEMA_1_ONLY, reader: RecordReader = readerOf(member, handle)): JobView {
    // The name shown is the newest version's (`ai_jobs.name`). A responsible person who is not owner/admin
    // gets it only while they read every place that version names — an admin may have named the job after
    // a place (「経理部の月次報告」) they cannot read; otherwise the neutral 「自動の仕事」.
    const out: JobView = {
      id: job.id, name: nameFor(member, handle, job), state: job.state, actingUserId: job.actingUserId, latestVersion: job.latestVersion,
      approvedVersion: job.approvedVersion, accepted: consentAccepted(handle, job), pausedReason: job.pausedReason,
      waiting: waitingOf(handle, job, handle.jobs.stopped()), createdBy: job.createdBy, createdAt: job.createdAt, updatedAt: job.updatedAt,
      ...whenOf(member, handle, job, reads, reader),
      ...forViewer(member, handle, job),
      deliverTo: placeView(member, handle, job),
      ...chainOf(member, handle, job, reader),
      proposal: proposalView(handle, job),
    }
    if (withVersions) {
      out.versions = handle.jobs.versions(job.id).map((v): JobVersionView => {
        const definition = definitionOf(v)
        // A responsible person who is not owner/admin sees a version's definition only while they read
        // every place it names (a draft may name one they cannot: its name is not theirs to learn).
        // A start record the viewer cannot read (stage 4a): the version is hidden from them, owners and admins too (⑥).
        // A shape this server does not know (stage 4b-0.5): nobody, owners and admins included, gets its fingerprints —
        // a sha256 of a shape another build reads lets someone test guesses, and nothing here could vouch for it.
        const shown = fingerprintShown(member, handle, definition)
        // A shape the client does not read (or this server does not know) goes without its definition: an older
        // screen would fail on it (jobs.md "Shapes this build does not know").
        const readable = shownTo(v, reads) !== null
        return {
          // Hidden: the fingerprints too (a sha256 of a known shape lets someone test guesses of a place's name).
          version: v.version, fingerprint: shown ? v.fingerprint : null, consentFingerprint: shown ? v.consentFingerprint : null,
          definition: shown && readable ? definition : null,
          ...(readable ? {} : { needsUpdate: true as const }),
          ...(shown && readable ? siteFieldNames(handle, definition) : {}),
          createdBy: v.createdBy, createdAt: v.createdAt, approvedBy: v.approvedBy, approvedAt: v.approvedAt, acceptedBy: v.acceptedBy, acceptedAt: v.acceptedAt,
        }
      })
    }
    return out
  }

  /**
   * The body's definition, checked and pinned: a procedure's Skill fingerprint is the server's (read
   * now), never the caller's; the responsible person must be a member now.
   */
  /**
   * A set watch's department Skills, pinned into `input` (changed in place): `run.procedure.fingerprint` and each
   * `grant.reads.skills[].fingerprint` the tree read now, and — for schema 5 — `decision` the reasons of the run's Skill. A
   * Skill that is not there (an invalid place or name too) → `JOB_SKILL_MISSING`; the run's Skill without a valid
   * `decision.json` → `JOB_SKILL_DECISION_MISSING`.
   */
  async function pinDepartmentSkills(companyId: string, input: Record<string, unknown>): Promise<Outcome<void>> {
    if (!deps.hasCompanyFolder(companyId)) return SKILL_NOT_HERE()
    const read = async (pin: Record<string, unknown>) => (typeof pin.place === 'string' && typeof pin.skill === 'string'
      ? (await deps.departmentSkill?.(companyId, pin.place, pin.skill)) ?? null : null)
    const run = input.run as Record<string, unknown>
    const procedure = run.procedure as Record<string, unknown>
    const found = await read(procedure)
    if (!found) return DEPARTMENT_SKILL_MISSING()
    input.run = { ...run, procedure: { ...procedure, fingerprint: found.tree } }
    if (input.schema === JOB_SET_WATCH_SCHEMA) {
      const decision = found.decision === null ? null : parseJobDecisionFile(found.decision)
      if (!decision) return DECISION_MISSING()
      input.decision = decision
    }
    const grant = input.grant
    if (isObject(grant) && isObject(grant.reads) && Array.isArray(grant.reads.skills)) {
      const skills: unknown[] = []
      for (const pin of grant.reads.skills as unknown[]) {
        if (!isObject(pin)) { skills.push(pin); continue }
        const f = await read(pin)
        if (!f) return DEPARTMENT_SKILL_MISSING()
        skills.push({ ...pin, fingerprint: f.tree })
      }
      input.grant = { ...grant, reads: { ...grant.reads, skills } }
    }
    return ok(undefined)
  }

  async function definitionFrom(companyId: string, body: unknown, withBase = false): Promise<Outcome<{ definition: JobDefinition; canonical: string }>> {
    // An edit may name the version it was made from (`baseVersion`, required for a job from a member's proposal).
    if (!isObject(body) || !isObject(body.definition) || !Object.keys(body).every(k => k === 'definition' || (withBase && k === 'baseVersion'))) {
      return BAD_BODY(withBase ? '{ definition, baseVersion? }' : '{ definition }')
    }
    const input: Record<string, unknown> = { ...body.definition }
    let tree: string | null | undefined
    let missing = SKILL_MISSING
    if (isObject(input.run) && input.run.kind === 'procedure' && isObject(input.run.procedure)) {
      const procedure = input.run.procedure
      if (procedure.source === 'department_skill') {
        // A set watch (schema 5): the server pins the department Skill it runs and each it reads at their trees now, and copies
        // the reasons the run's Skill declares (`decision.json`) — never the caller's fingerprints or reasons.
        const pinned = await pinDepartmentSkills(companyId, input)
        if (!pinned.ok) return pinned
      } else if (procedure.source === 'shelf_skill') {
        // A company without the shared folder (B PR 5a): the shelf Skill `item`, at its current version, as
        // the responsible person reads it — the server fills its name and version, never the caller.
        if (deps.hasCompanyFolder(companyId)) return SHELF_NOT_HERE()
        missing = SHELF_SKILL_MISSING
        const acting = typeof input.actingUser === 'string' ? input.actingUser : ''
        const actingMember = acting ? memberNow(roleOfNow, companyId, acting) : null
        const found = actingMember !== null && typeof procedure.item === 'string' ? deps.shelfSkill?.(actingMember, procedure.item) : null
        tree = found && found.readable ? found.current : null
        input.run = { ...input.run, procedure: { ...procedure, skill: found && found.readable ? found.name : procedure.skill, fingerprint: tree ?? '' } }
      } else {
        if (!deps.hasCompanyFolder(companyId)) return SKILL_NOT_HERE()
        const skill = procedure.skill
        tree = typeof skill === 'string' ? await deps.skillTree(companyId, skill) : null
        input.run = { ...input.run, procedure: { ...procedure, fingerprint: tree ?? '' } }
      }
    }
    const parsed = parseJobDefinition(input)
    if (!parsed.ok && parsed.problems.includes('trigger.startRecord.REQUIRED')) return NEEDS_NARROWING()
    if (!parsed.ok) {
      // Everything else was right and only the Skill is not the company's: say that, not "bad definition".
      if (tree === null && parsed.problems.every(p => p === 'run.procedure.fingerprint.BAD' || p === 'run.procedure.skill.BAD') && parsed.problems.includes('run.procedure.fingerprint.BAD')) return missing()
      return BAD_DEFINITION(parsed.problems)
    }
    if (memberships.roleOf(companyId, parsed.definition.actingUser) === null) return BAD_DEFINITION(['actingUser.NOT_MEMBER'])
    return ok({ definition: parsed.definition, canonical: jobDefinitionCanonical(parsed.definition) })
  }


  /** `{ version, fingerprint? }` (and, for an acceptance, `place?`: the deliverable place chosen, checked by `accept`). */
  function versionBody(body: unknown, withPlace = false): { version: number; fingerprint: string | null; place: unknown } | null {
    if (!isObject(body)) return null
    const keys = Object.keys(body)
    if (!keys.every(k => k === 'version' || k === 'fingerprint' || (withPlace && k === 'place'))) return null
    if (typeof body.version !== 'number' || !Number.isInteger(body.version) || body.version < 1) return null
    if (body.fingerprint !== undefined && typeof body.fingerprint !== 'string') return null
    return { version: body.version, fingerprint: (body.fingerprint as string | undefined) ?? null, place: body.place }
  }

  /**
   * The deliverable place outside, as a view shows it (jobs.md "A deliverable place outside"): its kind's words,
   * whether the responsible person chose one and whether it is usable now; its name and when the pick ends only
   * to that person (a Drive folder's name is theirs: never anyone else's to read, owners and admins included).
   */
  function placeView(member: Member, handle: CompanyData, job: JobRow): JobView['deliverTo'] {
    const shownVersion = job.approvedVersion === null ? handle.jobs.version(job.id, job.latestVersion) : handle.jobs.version(job.id, job.approvedVersion)
    const wanted = shownVersion ? definitionOf(shownVersion)?.grant.deliverTo : undefined
    if (!wanted) return null
    const chosen = job.acceptedPlace && job.acceptedPlace.connector === wanted.connector && job.acceptedPlace.kind === wanted.kind ? job.acceptedPlace : null
    const responsible = responsibleOf(handle, job)
    const live = chosen ? deps.places?.live(handle.companyId, responsible, chosen) ?? null : null
    const theirs = member.userId === responsible
    return {
      connector: wanted.connector, kind: wanted.kind, label: jobDeliveryLabel(wanted) ?? wanted.kind, chosen: chosen !== null, usable: chosen !== null && live !== null,
      name: theirs && live ? live.name : null, expiresAt: theirs && live ? live.expiresAt : null,
    }
  }

  /** The proposal the job came from (jobs.md "Member proposals"): who proposed it, which version, its state; null for any other job. */
  function proposalView(handle: CompanyData, job: JobRow): JobView['proposal'] {
    const p = handle.jobs.proposalOfJob(job.id)
    return p ? { id: p.id, proposerId: p.proposerId, submittedVersion: p.submittedVersion, state: p.state, returnReason: p.returnReason } : null
  }

  /** Pause each job the member is responsible for, for `reason`, and tell every owner / admin (in the caller's transaction). */
  function pauseFor(companyId: string, jobs: JobRow[], reason: JobPauseReason, actorId: string) {
    if (jobs.length === 0) return
    const handle = companyData.forCompany(companyId)
    const at = clock.now()
    const admins = memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role)).map(m => m.user_id)
    let told = false
    for (const job of jobs) {
      if (job.state === 'retired' || job.pausedReason === reason) continue
      handle.jobs.setState(job.id, 'paused', reason, actorId, at)
      deps.occurrenceHolds?.holdDue(companyId, job.id, 'JOB_PAUSED')
      handle.notifications.insert(admins.map(userId => ({
        id: ids.newId(), userId, kind: 'job_paused', recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: `job_paused:${job.id}:${reason}:${at}`, createdAt: at, readAt: null,
      })))
      told = true
    }
    // The apps re-read at once (a bare signal; never fails the change).
    if (told) { try { deps.noticesChanged?.(companyId, admins) } catch { /* their own check catches up */ } }
  }

  /**
   * What 「見張るやることを選び直す」 needs now (owner decision ①; stage 4b-1 asks it twice — before the Skill is read and inside
   * the write's transaction): the job still theirs to control (the approved version's responsible person), not retired,
   * `version` its approved and newest version (no draft waiting), a shape this server and the screen read, an event job;
   * the new version (only the start record differs) parses, and the record is a start record both the member and the
   * responsible person read (they are one person) — for a job run by the PC (schema 3) also one whose assignee is them now.
   */
  function rewatchChecks(member: Member, handle: CompanyData, jobId: string, version: number, recordId: string, reads: readonly number[]): Outcome<{ next: JobDefinition; current: JobRow }> {
    const current = handle.jobs.find(jobId)
    if (!current) return NOT_FOUND()
    if (!controls(handle, current, member.userId)) return NOT_RESPONSIBLE_TO_REWATCH()
    if (current.state === 'retired') return RETIRED()
    if (current.approvedVersion !== version) return FINGERPRINT_CHANGED()
    if (current.latestVersion !== current.approvedVersion) return DRAFT_WAITING()
    const approved = handle.jobs.version(jobId, current.approvedVersion) as JobVersionRow
    const definition = definitionOf(approved)
    if (definition === null) return SCHEMA_UNKNOWN()
    if (!reads.includes(approved.schema)) return NEEDS_NEWER_SCREEN()
    if (!isRecordTrigger(definition.trigger)) return NOT_EVENT_JOB()
    const parsed = parseJobDefinition({ ...definition, trigger: { ...definition.trigger, startRecord: recordId } })
    if (!parsed.ok) return BAD_DEFINITION(parsed.problems)
    const next = parsed.definition
    const problems = triggerProblems(handle, next, member)
    if (problems.length > 0) return BAD_DEFINITION(problems)
    // Schema 3 (stage 4b-1): the AI acts on that やること as its assignee's — the one it is watched for (C5) — so one whose
    // assignee is someone else is refused as a start record that is not there (one code, never telling why).
    if (next.schema === 3) {
      const state = handle.records.states([recordId])[0]
      let assignee: unknown = null
      try { assignee = state ? (JSON.parse(state.fields) as Record<string, unknown>).assignee : null } catch { assignee = null }
      if (assignee !== next.actingUser) return BAD_DEFINITION(['trigger.startRecord.NOT_FOUND'])
    }
    return ok({ next, current })
  }

  return {
    /**
     * Whether a job of the member waits for them to finish their 「議事録を確認する」 themselves (job-set-watch.ts
     * `awaitsReviewDone`): then nothing else may finish it for them (outbound-mail.ts).
     */
    awaitsReviewDone(companyId: string, userId: string): boolean {
      return awaitsReviewDone(companyData.forCompany(companyId), userId)
    },
    /** `GET /jobs`: owner/admin every job; anyone else the jobs they are responsible for. */
    list(member: Member, reads: readonly number[] = SCHEMA_1_ONLY): Outcome<JobList> {
      const handle = companyData.forCompany(member.companyId)
      const full = hasFullAccess(member.role)
      const rows = full ? handle.jobs.list() : handle.jobs.listFor(member.userId)
      // One reader for the whole answer (the company's rules read once).
      const reader = readerOf(member, handle)
      return ok({ stopped: handle.jobs.stopped(), canManage: full, jobs: rows.map(j => view(member, handle, j, false, reads, reader)) })
    },

    /**
     * `GET /automations` (design memo 12-23 §4, PR 4): the viewer's 自動の仕事 — the jobs `GET /jobs` gives them, live ones only,
     * and for an owner / admin the business plugins' triggered steps nobody runs yet — each with its 準備の答え. Read only.
     */
    automations(member: Member): Outcome<AutomationList> {
      const handle = companyData.forCompany(member.companyId)
      const full = hasFullAccess(member.role)
      const rows = (full ? handle.jobs.list() : handle.jobs.listFor(member.userId)).filter(j => j.state !== 'retired')
      const reader = readerOf(member, handle)
      const stopped = (userId: string) => aiStopCovers(deps.aiStops?.({ companyId: member.companyId, userId }), 'unattended-run')
      const views = rows.map(j => {
        const v = view(member, handle, j, false, deps.knownSchemas ?? JOB_SCHEMAS, reader)
        return { ...v, mayResume: mayResume(handle, j, member), pausedBy: j.pausedBy, aiStopped: stopped(v.approved?.responsibleUserId ?? v.actingUserId) }
      })
      const companyMembers = new Set(memberships.listByCompany(member.companyId).map(m => m.user_id))
      const wanted = [...new Set(views.flatMap(v => [v.approved?.responsibleUserId ?? v.actingUserId, ...(v.pausedBy ? [v.pausedBy] : [])]))].filter(id => companyMembers.has(id))
      const accounts = wanted.length > 0 && deps.accounts ? deps.accounts.byIds(wanted) : new Map()
      return ok(automationList({
        viewer: { userId: member.userId, isAdmin: full },
        views,
        allJobsStopped: handle.jobs.stopped(),
        // The steps are an owner / admin's list, or what a member's own jobs are (none: nothing to read).
        steps: full || rows.length > 0 ? deps.automationSteps?.(member.companyId) ?? [] : [],
        nameOf: id => (companyMembers.has(id) ? accounts.get(id)?.name?.trim() || null : null),
        hiddenName: HIDDEN_JOB_NAME,
        checkedAt: clock.now(),
      }))
    },

    /** `GET /jobs/:jobId`: with every version, newest first. */
    get(member: Member, jobId: string, reads: readonly number[] = SCHEMA_1_ONLY): Outcome<JobView> {
      const found = visibleJob(member, jobId)
      if (!found) return NOT_FOUND()
      return ok(view(member, found.handle, found.job, true, reads))
    },

    /** `POST /jobs { definition }` (owner/admin): a draft with its first version. */
    async create(member: Member, body: unknown, reads: readonly number[] = SCHEMA_1_ONLY): Promise<Outcome<JobView>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', JOBS_FORBIDDEN)
      const parsed = await definitionFrom(member.companyId, body)
      if (!parsed.ok) return parsed
      const { definition, canonical } = parsed.value
      const handle = companyData.forCompany(member.companyId)
      // Schema 4 comes only from a member's submitted candidate (jobs.md "Member proposals"), whatever the screen reads.
      if (definition.schema === JOB_PROPOSAL_SCHEMA) return PROPOSAL_ONLY()
      if (definition.schema === JOB_PLUGIN_STEP_SCHEMA) return STEP_SERVER_ONLY()
      // A shape the screen did not say it reads is never made from it (stage 4a: schema 2 from a 4a client only).
      if (!reads.includes(definition.schema)) return NEEDS_NEWER_SCREEN()
      const problems = triggerProblems(handle, definition, member)
      if (problems.length > 0) return BAD_DEFINITION(problems)
      const at = clock.now()
      const id = newJobId(ids.newId().replace(/-/g, '').toLowerCase())
      handle.jobs.create({
        id, name: definition.name, state: 'draft', actingUserId: definition.actingUser, latestVersion: 1, approvedVersion: null,
        approvedFingerprint: null, acceptedVersion: null, acceptedConsent: null, acceptedPlace: null, pausedReason: null, pausedBy: null, pausedAt: null,
        createdBy: member.userId, createdAt: at, updatedAt: at,
      }, versionRow(id, 1, definition, canonical, member.userId, at))
      return ok(view(member, handle, handle.jobs.find(id) as JobRow, true, reads))
    },

    /** `PUT /jobs/:jobId { definition }` (owner/admin): a new version; the approved one keeps running as it was. */
    async update(member: Member, jobId: string, body: unknown, reads: readonly number[] = SCHEMA_1_ONLY): Promise<Outcome<JobView & { changed: boolean }>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', JOBS_FORBIDDEN)
      const found = visibleJob(member, jobId)
      if (!found) return NOT_FOUND()
      if (found.job.state === 'retired') return RETIRED()
      // A screen that cannot show the newest version never writes over it (it was shown an empty form).
      const newest = found.handle.jobs.version(jobId, found.job.latestVersion)
      // Nor does a server that cannot read it (rolled back after a newer build wrote it), whatever the screen says it reads.
      if (newest && definitionOf(newest) === null) return SCHEMA_UNKNOWN()
      if (newest && !reads.includes(newest.schema)) return NEEDS_NEWER_SCREEN()
      // A plugin step's job stays the server's, also when a screen would turn it into another shape.
      if (newest?.schema === JOB_PLUGIN_STEP_SCHEMA) return STEP_SERVER_ONLY()
      // A job from a member's proposal (jobs.md "Member proposals"): never once withdrawn or returned, and only on top of
      // the version the screen showed (`baseVersion`, checked again in the write).
      const proposal = found.handle.jobs.proposalOfJob(jobId)
      if (isClosed(proposal)) return PROPOSAL_CLOSED()
      const base = isObject(body) ? body.baseVersion : undefined
      if (base !== undefined && (typeof base !== 'number' || !Number.isInteger(base) || base < 1)) return BAD_BODY('{ definition, baseVersion? }')
      if (proposal && base === undefined) return BAD_BODY('{ definition, baseVersion }')
      const parsed = await definitionFrom(member.companyId, body, true)
      if (!parsed.ok) return parsed
      const { definition, canonical } = parsed.value
      const { handle } = found
      if (!reads.includes(definition.schema)) return NEEDS_NEWER_SCREEN()
      if (definition.schema === JOB_PLUGIN_STEP_SCHEMA) return STEP_SERVER_ONLY()
      // Every version of a proposal's job keeps the shape it was proposed in (schema 4 from the chat, schema 5 from the app:
      // 4b-4 PR6b), and no other job becomes schema 4.
      const proposedSchema = proposal ? handle.jobs.version(jobId, proposal.submittedVersion)?.schema ?? JOB_PROPOSAL_SCHEMA : null
      if (proposal ? definition.schema !== proposedSchema : definition.schema === JOB_PROPOSAL_SCHEMA) return PROPOSAL_SCHEMA()
      const problems = triggerProblems(handle, definition, member)
      if (problems.length > 0) return BAD_DEFINITION(problems)
      const written = transactions.run((): Outcome<boolean> => {
        const job = handle.jobs.find(jobId) as JobRow
        // Checked again inside the write (the Skill was read asynchronously meanwhile).
        const proposalNow = handle.jobs.proposalOfJob(jobId)
        if (isClosed(proposalNow)) return PROPOSAL_CLOSED()
        // A proposal's job runs as its proposer, always (owner decision 2026-11-22): never handed to someone else by an edit.
        if (proposalNow && definition.actingUser !== proposalNow.proposerId) return RESPONSIBLE_FIXED()
        if (base !== undefined && job.latestVersion !== base) return NOT_LATEST()
        const latest = handle.jobs.version(jobId, job.latestVersion)
        if (latest && latest.definition === canonical) return ok(false)
        handle.jobs.addVersion(versionRow(jobId, job.latestVersion + 1, definition, canonical, member.userId, clock.now()), clock.now())
        return ok(true)
      })
      if (!written.ok) return written
      return ok({ ...view(member, handle, handle.jobs.find(jobId) as JobRow, true, reads), changed: written.value })
    },

    /** `POST /jobs/:jobId/approve { version, fingerprint? }` (owner/admin). */
    async approve(member: Member, jobId: string, body: unknown, reads: readonly number[] = SCHEMA_1_ONLY): Promise<Outcome<JobView>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', JOBS_FORBIDDEN)
      const found = visibleJob(member, jobId)
      if (!found) return NOT_FOUND()
      const b = versionBody(body)
      if (!b) return BAD_BODY('{ version, fingerprint? }')
      const { handle } = found
      const v = handle.jobs.version(jobId, b.version)
      if (!v) return VERSION_NOT_FOUND()
      // A shape this server does not know first, and a fingerprint compared only where the view shows it (no oracle).
      const definition = definitionOf(v)
      if (definition === null) return SCHEMA_UNKNOWN()
      if (b.fingerprint !== null && fingerprintShown(member, handle, definition) && b.fingerprint !== v.fingerprint) return FINGERPRINT_CHANGED()
      if (found.job.state === 'retired') return RETIRED()
      if (!reads.includes(v.schema)) return NEEDS_NEWER_SCREEN()
      // A plugin step's job is approved by the server when its person is chosen (`saveStepJob`), never from a screen.
      if (v.schema === JOB_PLUGIN_STEP_SCHEMA) return STEP_SERVER_ONLY()
      // A job from a member's proposal (jobs.md "Member proposals"): the newest version only, with the fingerprint shown;
      // never once withdrawn or returned. All checked again inside the write.
      const proposal = handle.jobs.proposalOfJob(jobId)
      if (proposal) {
        if (b.fingerprint === null) return BAD_BODY('{ version, fingerprint }')
        if (isClosed(proposal)) return PROPOSAL_CLOSED()
        if (v.version !== found.job.latestVersion) return NOT_LATEST()
      }
      const skill = await skillPinned(member.companyId, definition)
      if (!skill.ok) return skill
      // Stage 4a: the trigger again (a business plugin installed since may run that state as the AI's turn, ⑧).
      const problems = triggerProblems(handle, definition, member)
      if (problems.length > 0) return TRIGGER_NOT_ALLOWED(problems)
      let told = false
      const result = transactions.run((): Outcome<void> => {
        // Checked again inside the write: the membership or the rules may have changed meanwhile.
        const rights = withinRights(handle, definition)
        if (!rights.ok) return rights
        const setWatch = setWatchRefusal(handle, jobId, definition)
        if (!setWatch.ok) return setWatch
        const job = handle.jobs.find(jobId) as JobRow
        if (proposal) {
          // The proposal now: its first approval moves it (submitted → approved, compare-and-set — a withdrawal or a return
          // that came first wins); a later version's approval needs it approved already. Still the newest version.
          const now = handle.jobs.proposalOfJob(jobId) as JobProposalRow
          if (job.latestVersion !== v.version) return NOT_LATEST()
          if (now.state === 'submitted') {
            if (!handle.jobs.decideProposal(now.id, 'approved', { reason: null, by: member.userId, at: clock.now() })) return PROPOSAL_CLOSED()
          } else if (now.state !== 'approved') return PROPOSAL_CLOSED()
        }
        const state: JobState = job.state === 'draft' ? 'active' : job.state
        const at = clock.now()
        handle.jobs.approve(jobId, v.version, v.fingerprint, member.userId, at, state)
        // A set watch takes its Skills over from business plugin steps (4b-4 §3 ③): their open requests pinned to one of them
        // are closed here, whenever asked — a pause never closes them, so a request left open would come back to life if the
        // company later went back to the step. The approval waits for nothing (a run already going ends within its deadline).
        if (definition.schema === JOB_SET_WATCH_SCHEMA) handle.pluginSteps.closeRequestsForSkills(setWatchSkillNames(definition), jobId, at)
        // 「受け取りが要ります」 (jobs.md "The acceptance notice"): the responsible person, when this version's
        // consent is not the one they accepted — also when they approved it themself: approving is not accepting
        // (owner decision 2026-11-18), and the ask stays until their own 「受け取る」.
        if (v.consentFingerprint !== job.acceptedConsent) {
          told = handle.notifications.insert([{
            id: ids.newId(), userId: v.actingUserId, kind: 'job_accept_needed', recordId: '', recordVersion: 0, action: '', actorId: member.userId, actorKind: 'human',
            dedupeKey: `job_accept_needed:${jobId}:${v.version}`, createdAt: at, readAt: null,
          }]).length > 0
        }
        return ok(undefined)
      })
      if (!result.ok) return result
      // The app re-reads at once (a bare signal; never fails the approval).
      if (told) { try { deps.noticesChanged?.(member.companyId, [v.actingUserId]) } catch { /* their own check catches up */ } }
      return ok(view(member, handle, handle.jobs.find(jobId) as JobRow, true, reads))
    },

    /**
     * `POST /me/jobs/:jobId/accept { version, fingerprint?, place? }`: the approved version's responsible person, in
     * their own name. A version whose grant names a deliverable place outside needs `place` — that place, chosen by
     * them and usable now (their own live pick: `places.live`) — kept with the acceptance; any other version takes
     * none. Accepting again with another place replaces it (how an expired folder pick is chosen again).
     * `separatePress`: the client's 「受け取る」 is a press of its own (`JOB_ACCEPT_HEADER`, or the desktop app); without
     * it the acceptance is refused (`JOB_ACCEPT_SEPARATELY`: an old admin console accepting with the approval's press) —
     * approving and accepting are two presses, also for the same person (owner decision 2026-11-18).
     */
    async accept(member: Member, jobId: string, body: unknown, reads: readonly number[] = SCHEMA_1_ONLY, separatePress = false): Promise<Outcome<JobView>> {
      const found = visibleJob(member, jobId)
      if (!found) return NOT_FOUND()
      const b = versionBody(body, true)
      if (!b) return BAD_BODY('{ version, fingerprint?, place? }')
      const { handle, job } = found
      const v = handle.jobs.version(jobId, b.version)
      if (!v) return VERSION_NOT_FOUND()
      if (v.actingUserId !== member.userId) return refuse('forbidden', 'この自動の仕事の責任者だけが受け取れます。', { code: 'JOB_NOT_RESPONSIBLE' })
      // A shape this server does not know first, and a fingerprint compared only where the view shows it (no oracle).
      const definition = definitionOf(v)
      if (definition === null) return SCHEMA_UNKNOWN()
      if (b.fingerprint !== null && fingerprintShown(member, handle, definition) && b.fingerprint !== v.fingerprint) return FINGERPRINT_CHANGED()
      if (job.approvedVersion !== v.version) return refuse('conflict', 'まだ承認されていない版は受け取れません。', { code: 'JOB_NOT_APPROVED' })
      // What is accepted is what the screen showed: one that cannot show this shape never accepts it.
      if (!reads.includes(v.schema)) return NEEDS_NEWER_SCREEN()
      const wanted = definition.grant.deliverTo
      if (!wanted && b.place !== undefined) return BAD_BODY('{ version, fingerprint? } (this job has no place to choose)')
      const place = wanted ? parseJobAcceptedPlace(b.place, wanted) : null
      if (wanted && b.place !== undefined && !place) return BAD_BODY('{ version, fingerprint?, place: { connector, kind, ref } }')
      if (wanted && !place) return PLACE_NEEDED()
      // What is accepted must still be what was pinned: a Skill deleted or changed since refuses it.
      const skill = await skillPinned(member.companyId, definition)
      if (!skill.ok) return skill
      const problems = triggerProblems(handle, definition, null)
      if (problems.length > 0) return TRIGGER_NOT_ALLOWED(problems)
      // Last of the checks, so a screen still learns what else is wrong: only a press of its own accepts. Not by who
      // approved (`approved_by` keeps the first approver: an old tab re-approving a version someone else approved
      // would pass) — no caller but an old admin console's approval press sends neither the header nor an app build.
      if (!separatePress) return ACCEPT_SEPARATELY()
      const told = new Set<string>()
      const result = transactions.run((): Outcome<void> => {
        const rights = withinRights(handle, definition)
        if (!rights.ok) return rights
        const setWatch = setWatchRefusal(handle, jobId, definition)
        if (!setWatch.ok) return setWatch
        // The place must be theirs and usable now (their own live pick): the run later puts only there.
        if (place && !deps.places?.live(member.companyId, member.userId, place)) return PLACE_NOT_USABLE()
        const at = clock.now()
        // Accepting the same consent again changes nothing of what an event job has seen (Codex review of #700).
        const again = handle.jobs.find(jobId)?.acceptedConsent === v.consentFingerprint && handle.jobs.eventCursor(jobId) !== null
        // A new consent accepted before the clock looked: what the watched record did meanwhile never runs, and when it
        // reached the watched state the chain stops (`VERSION_EVENT`, owner decision ①; Codex review of #700).
        if (isRecordTrigger(definition.trigger) && !again && handle.jobs.eventCursor(jobId) !== null) events.dropUntilNow(handle, jobId, 'VERSION_EVENT', told)
        handle.jobs.accept(jobId, v.version, v.consentFingerprint, member.userId, at, place)
        // An event job (stage 4a) looks at what happens from its acceptance on — never back in time.
        if (isRecordTrigger(definition.trigger) && !again) handle.jobs.startEventCursor(jobId, definition.trigger.startRecord, at)
        // A set watch (4b-4 PR2): its cursor at now and its boundary there — only a meeting first read and a record made after
        // this acceptance of a new consent is ever its (the switch boundary, §2-3 / §3 ①).
        // A step started by a meeting's minutes (2c, §15-2): the same cursor and boundary — only a meeting first read after this
        // acceptance is ever its.
        if ((isSetTrigger(definition.trigger) || isStepEventTrigger(definition.trigger)) && !again) handle.jobs.startSetCursor(jobId, at)
        return ok(undefined)
      })
      if (!result.ok) return result
      if (told.size > 0) { try { deps.noticesChanged?.(member.companyId, [...told]) } catch { /* their own check catches up */ } }
      return ok(view(member, handle, handle.jobs.find(jobId) as JobRow, true, reads))
    },

    /** `POST /jobs/:jobId/pause`: owner/admin (`ADMIN`), or the responsible person (`BY_RESPONSIBLE`). */
    pause(member: Member, jobId: string, reads: readonly number[] = SCHEMA_1_ONLY): Outcome<JobView> {
      const found = visibleJob(member, jobId)
      if (!found) return NOT_FOUND()
      const { handle, job } = found
      if (!hasFullAccess(member.role) && !controls(handle, job, member.userId)) return NOT_RESPONSIBLE()
      if (job.state === 'retired') return RETIRED()
      const reason: JobPauseReason = hasFullAccess(member.role) ? 'ADMIN' : 'BY_RESPONSIBLE'
      // An owner/admin's pause holds over the responsible person's own (who could otherwise resume it); a system pause stays as it is.
      if (job.state !== 'paused' || (reason === 'ADMIN' && job.pausedReason === 'BY_RESPONSIBLE')) {
        transactions.run(() => {
          handle.jobs.setState(jobId, 'paused', reason, member.userId, clock.now())
          // Nothing still waiting runs after this pause, also not after resuming.
          deps.occurrenceHolds?.holdDue(member.companyId, jobId, 'JOB_PAUSED')
        })
      }
      return ok(view(member, handle, handle.jobs.find(jobId) as JobRow, true, reads))
    },

    /**
     * `POST /jobs/:jobId/resume`: owner/admin any pause (an approved version's responsible person and
     * rights checked again); the responsible person only a pause they made themselves.
     */
    async resume(member: Member, jobId: string, reads: readonly number[] = SCHEMA_1_ONLY): Promise<Outcome<JobView>> {
      const found = visibleJob(member, jobId)
      if (!found) return NOT_FOUND()
      const { handle, job } = found
      if (job.state !== 'paused') return ok(view(member, handle, job, true, reads))
      if (!mayResume(handle, job, member)) return PAUSED_BY_OTHER()
      // The pause this press lifts, as read now: the write below happens only while the job still holds exactly it.
      const from: JobPauseSnapshot = { pausedReason: job.pausedReason, pausedBy: job.pausedBy, pausedAt: job.pausedAt, approvedVersion: job.approvedVersion }
      if (job.approvedVersion !== null) {
        const approved = handle.jobs.version(jobId, job.approvedVersion) as JobVersionRow
        // Rights and the Skill cannot be checked on a shape this server does not know: it stays paused here.
        const definition = definitionOf(approved)
        if (definition === null) return SCHEMA_UNKNOWN()
        const skill = await skillPinned(member.companyId, definition)
        if (!skill.ok) return skill
      }
      // Re-checked after the await (SERVERCORE-1, jobs.md "Resume checks again"): a stop that landed meanwhile — an
      // admin's, the server's (the responsible person left, lost rights), another reason or person, another approved
      // version — always wins; a second resume of the same pause writes nothing. Who presses is read again too: an
      // owner / admin demoted (or removed) meanwhile is answered as a press arriving now would be, and the answer's view
      // is built for the member as they are now.
      const result = transactions.run((): Outcome<Member> => {
        const now = memberNow(roleOfNow, member.companyId, member.userId)
        const current = handle.jobs.find(jobId) as JobRow
        if (now === null || (!hasFullAccess(now.role) && !isResponsible(handle, current, member.userId))) return NOT_FOUND()
        if (current.state !== 'paused') return ok(now)
        if (!mayResume(handle, current, { userId: member.userId, role: now.role })) return PAUSED_BY_OTHER()
        if (!samePause(current, from)) return PAUSE_CHANGED()
        if (current.approvedVersion !== null) {
          const approved = handle.jobs.version(jobId, current.approvedVersion) as JobVersionRow
          const definition = definitionOf(approved)
          const rights = withinRights(handle, definition)
          if (!rights.ok) return rights
          // `withinRights` refused an unknown shape: the definition is there.
          const setWatch = setWatchRefusal(handle, jobId, definition as JobDefinition)
          if (!setWatch.ok) return setWatch
        }
        if (!handle.jobs.resume(jobId, from, current.approvedVersion === null ? 'draft' : 'active', clock.now())) return PAUSE_CHANGED()
        // A slot that passed while it was paused is held, never made due afterwards.
        deps.occurrenceHolds?.holdPassedSlot(member.companyId, jobId, 'JOB_PAUSED')
        return ok(now)
      })
      if (!result.ok) return result
      return ok(view(result.value, handle, handle.jobs.find(jobId) as JobRow, true, reads))
    },

    /** `PUT /jobs-stop { stopped }` (owner/admin): 「自動の仕事をすべて止める」 (owner decision D8). */
    setStopped(member: Member, body: unknown): Outcome<{ stopped: boolean }> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', JOBS_FORBIDDEN)
      if (!isObject(body) || Object.keys(body).length !== 1 || typeof body.stopped !== 'boolean') return BAD_BODY('{ stopped: boolean }')
      const handle = companyData.forCompany(member.companyId)
      const stopped = body.stopped
      transactions.run(() => {
        const was = handle.jobs.stopped()
        handle.jobs.setStopped(stopped, member.userId, clock.now())
        // Begins: nothing still waiting runs. Ends: a slot that passed while it lasted is held, never made due.
        if (stopped) deps.occurrenceHolds?.holdDue(member.companyId, null, 'COMPANY_STOPPED')
        else if (was) deps.occurrenceHolds?.holdPassedSlot(member.companyId, null, 'COMPANY_STOPPED')
      })
      return ok({ stopped })
    },

    /**
     * The member left the company (`companies.removeMember`, in its transaction): every job whose newest
     * or approved version names them is paused (`OWNER_LEFT`) and every owner / admin is told.
     */
    memberLeft(companyId: string, userId: string, actorId: string): void {
      pauseFor(companyId, jobsOf(companyId).listFor(userId), 'OWNER_LEFT', actorId)
    },

    /**
     * The member's role changed (`companies.changeRole`, in its transaction): a job whose approved
     * version they are responsible for and no longer fits within what they may read is paused
     * (`OWNER_RIGHTS_CHANGED`) and every owner / admin is told. (A permission rule changed elsewhere is
     * not looked at here: the run's own checks come with PR 3b / 5, design memo §4-2.)
     */
    roleChanged(companyId: string, userId: string, actorId: string): void {
      const handle = companyData.forCompany(companyId)
      const acting = memberNow(roleOfNow, companyId, userId)
      if (acting === null) return
      const lost = handle.jobs.listFor(userId).filter(job => {
        if (job.approvedVersion === null) return false
        if (job.state === 'paused' && JOB_SYSTEM_PAUSE_REASONS.includes(job.pausedReason as JobPauseReason)) return false
        const v = handle.jobs.version(job.id, job.approvedVersion)
        if (!v || v.actingUserId !== userId) return false
        // A shape this server does not know never runs here anyway: not paused for a reason it cannot judge.
        const definition = definitionOf(v)
        return definition !== null && !fitsRights(handle, acting, definition)
      })
      pauseFor(companyId, lost, 'OWNER_RIGHTS_CHANGED', actorId)
    },

    /**
     * `GET /jobs/:jobId/occurrences`: the job's occurrences (newest slot first, ≤ 100) for the same people
     * as the job (anyone else: the same 404). Slots, states and short codes only — no name, no place.
     */
    occurrences(member: Member, jobId: string): Outcome<{ occurrences: JobOccurrenceView[] }> {
      const found = visibleJob(member, jobId)
      if (!found) return NOT_FOUND()
      // 「もう一度」 (B PR 5b): whether it works now and why not, only for those who may press it (owner / admin; since
      // stage 4b-1 also an event PC occurrence's responsible person, D11, and a PC time occurrence's that their PC never took,
      // ［いま動かす］ — `viewFor` decides).
      const retry = deps.occurrenceRetry
      return ok({
        // Only what the viewer may see (⑥): an event occurrence of a record they cannot read is not there, owners and admins too.
        occurrences: shownOccurrences(member, found.handle, jobId, OCCURRENCES_LISTED)
          .map((o): JobOccurrenceView => ({ ...occurrenceView(o), ...(retry ? retry(member, o) : {}) })),
      })
    },

    /**
     * Whether the version's responsible person may still run it now (the run's re-check, like approval's,
     * jobs.md "The runner"): null, or why not (`OWNER_LEFT`: not a member; `OWNER_RIGHTS_CHANGED`: a
     * place it names is no longer theirs to read or write).
     */
    runnerRefusal(companyId: string, version: JobVersionRow): 'OWNER_LEFT' | 'OWNER_RIGHTS_CHANGED' | null {
      const handle = companyData.forCompany(companyId)
      const definition = definitionOf(version)
      // Every runner skips a shape it does not know before asking; here it fails closed all the same.
      if (definition === null) return 'OWNER_RIGHTS_CHANGED'
      const acting = memberNow(roleOfNow, companyId, definition.actingUser)
      if (acting === null) return 'OWNER_LEFT'
      return fitsRights(handle, acting, definition) ? null : 'OWNER_RIGHTS_CHANGED'
    },

    /**
     * A PC run's pinned Skill is still there for its responsible person to fetch (B PR 5a, the claim): a shelf
     * Skill's pinned version is still stored at a place they read. A tree id of the shared folder is the
     * app's to find in its clone (true here): the pinned procedure runs even after the Skill changed.
     */
    pinnedSkillKept(companyId: string, version: JobVersionRow): boolean {
      const definition = definitionOf(version)
      if (definition === null) return false
      if (definition.run.kind !== 'procedure' || definition.run.procedure.source !== 'shelf_skill') return true
      const acting = memberNow(roleOfNow, companyId, definition.actingUser)
      const found = acting === null ? null : deps.shelfSkill?.(acting, definition.run.procedure.item, definition.run.procedure.fingerprint)
      return !!found && found.readable && found.kept
    },

    /**
     * The name of one version as the member may read it (stage 4b-1, `GET /me/job-occurrences`): that version's own name
     * while they read every place it names, else `HIDDEN_JOB_NAME` — never the job's newer name or versions.
     */
    pinnedNameOf(member: Member, version: JobVersionRow): string {
      const handle = companyData.forCompany(member.companyId)
      const definition = definitionOf(version)
      return definition !== null && (hasFullAccess(member.role) || readsAll(handle, member, definition)) ? definition.name : HIDDEN_JOB_NAME
    },

    /** The job's name for the member (`nameFor`: 「自動の仕事」 unless they read every place the newest version names), or null when they may not see the job. */
    nameOf(member: Member, jobId: string): string | null {
      const found = visibleJob(member, jobId)
      return found ? nameFor(member, found.handle, found.job) : null
    },

    /** Pause the job for a reason the server found (in the caller's transaction) and tell every owner / admin (`job_paused`). */
    pauseBySystem(companyId: string, jobId: string, reason: 'OWNER_LEFT' | 'OWNER_RIGHTS_CHANGED'): void {
      const job = jobsOf(companyId).find(jobId)
      if (job) pauseFor(companyId, [job], reason, JOB_ACTOR.id)
    },

    /**
     * An occurrence notice's words for the member now, or null when they may not see the job (owner/admin, or its responsible
     * person); with the occurrence's state now (whether the notice is settled: notifications.md "Settled notices").
     */
    occurrenceNotice(member: Member, jobId: string, occurrenceId: string): { name: string; dueSlot: string; outcomeCode: string | null; state: JobOccurrenceRow['state']; actingUserId: string | null } | null {
      const found = visibleJob(member, jobId)
      if (!found) return null
      const occ = found.handle.jobs.occurrence(occurrenceId)
      if (!occ || occ.jobId !== jobId || !eventShown(found.handle, member, occ)) return null
      // Whose ACB a stop's cause speaks of: the occurrence's own version's responsible person.
      const actingUserId = found.handle.jobs.version(jobId, occ.jobVersion)?.actingUserId ?? null
      return { name: nameFor(member, found.handle, found.job), dueSlot: shownSlot(occ), outcomeCode: occ.outcomeCode, state: occ.state, actingUserId }
    },

    /** Whether the member may see this occurrence of a job they see (⑥: an event one only while they read its record). */
    occurrenceShown(member: Member, occ: JobOccurrenceRow): boolean {
      return eventShown(companyData.forCompany(member.companyId), member, occ)
    },

    /**
     * 「止まっています」 (`job_chain_stopped`, owner decision ①)'s words for the member now: the job's name and the cause as
     * they may read it — only while they see the job, that very stop (`at`) still stands and it is theirs to see now
     * (`chainOf`: a reader of its record, or the responsible person — D7); else null.
     */
    chainStopNotice(member: Member, jobId: string, at: string): { name: string; why: string } | null {
      const found = visibleJob(member, jobId)
      if (!found || found.handle.jobs.eventCursor(jobId)?.chainStop?.at !== at) return null
      const chain = chainOf(member, found.handle, found.job, readerOf(member, found.handle)).chainStopped
      return chain ? { name: nameFor(member, found.handle, found.job), why: chain.why } : null
    },

    /**
     * 「1日の上限を超えた」 (`job_day_limit`, 4b-4 PR2)'s words for the member now: the set watch's name, only while they are its
     * approved version's responsible person (the notice was theirs alone; a hand-over ends it) — else null. Never a meeting's
     * name or a count.
     */
    dayLimitNotice(member: Member, jobId: string): { name: string } | null {
      const found = visibleJob(member, jobId)
      if (!found || found.job.approvedVersion === null) return null
      const approved = found.handle.jobs.version(jobId, found.job.approvedVersion)
      const trigger = approved ? definitionOf(approved)?.trigger : undefined
      if (!approved || approved.actingUserId !== member.userId || !(isSetTrigger(trigger) || isStepEventTrigger(trigger))) return null
      return { name: nameFor(member, found.handle, found.job) }
    },

    /**
     * `POST /me/jobs/:jobId/watch { version, recordId }` (owner decision ①): the responsible person chooses the next
     * watched やること themselves. A new version that differs from the approved one only in its start record, approved and
     * accepted by that one press (the trigger is part of what they accept; nobody else's consent is involved) — the
     * record checked as any start record (they read it, a やること, not 「AI の番」). Only the approved version's
     * responsible person, only on the version shown (`version`), not while a newer draft waits for approval, and only on
     * top of a consent they have accepted (the press accepts the new version: never what they did not see, stage 4b-0).
     */
    async rewatch(member: Member, jobId: string, body: unknown, reads: readonly number[] = SCHEMA_1_ONLY): Promise<Outcome<JobView>> {
      const found = visibleJob(member, jobId)
      if (!found) return NOT_FOUND()
      const b = isObject(body) && Object.keys(body).every(k => k === 'version' || k === 'recordId') ? body : null
      if (!b || typeof b.version !== 'number' || !Number.isInteger(b.version) || typeof b.recordId !== 'string' || !RECORD_ID_RE.test(b.recordId)) {
        return BAD_BODY('{ version, recordId }')
      }
      const { handle } = found
      const version = b.version
      const recordId = b.recordId
      const pre = rewatchChecks(member, handle, jobId, version, recordId, reads)
      if (!pre.ok) return pre
      // An event job run by the PC (schema 3, stage 4b-1): its pinned Skill must still be what was pinned (the press
      // approves and accepts a new version of it) — read asynchronously, so everything that can change meanwhile is
      // checked again inside the write's transaction below (owner memo §6 「選び直しの残り」).
      const skill = await skillPinned(member.companyId, pre.value.next)
      if (!skill.ok) return skill
      const result = transactions.run((): Outcome<void> => {
        // Again, now: still the job's responsible person, not retired, the version shown, no draft waiting, the record
        // theirs to read (and the responsible person's: the same person), its assignee them (schema 3), a member with the rights.
        const again = rewatchChecks(member, handle, jobId, version, recordId, reads)
        if (!again.ok) return again
        const { next, current } = again.value
        const rights = withinRights(handle, next)
        if (!rights.ok) return rights
        // A rewatch approves and accepts in one press: only on top of content the person has accepted already, else it
        // would accept what they never saw (an AI grant, a place). The app normally offers no picker then; the server decides.
        if (!consentAccepted(handle, current)) return ACCEPT_BEFORE_REWATCH()
        // The place outside the version names must still be theirs and usable (stage 4b-1): the press accepts it again.
        if (next.grant.deliverTo) {
          const chosen = current.acceptedPlace
          const usable = !!chosen && chosen.connector === next.grant.deliverTo.connector && chosen.kind === next.grant.deliverTo.kind
            && deps.places?.live(member.companyId, next.actingUser, chosen) != null
          if (!usable) return PLACE_NOT_USABLE()
        }
        const at = clock.now()
        const canonical = jobDefinitionCanonical(next)
        const row = versionRow(jobId, current.latestVersion + 1, next, canonical, member.userId, at)
        handle.jobs.addVersion(row, at)
        handle.jobs.approve(jobId, row.version, row.fingerprint, member.userId, at, current.state)
        handle.jobs.accept(jobId, row.version, row.consentFingerprint, member.userId, at, current.acceptedPlace)
        // The record chosen: the watch starts over there, the stop is gone — also when it is the start record it began
        // from (an explicit choice is never the chain's position kept; Codex review of #700).
        // Kept as a defence: an accepted job always has its cursor (acceptance starts it), so this starts nothing new.
        handle.jobs.startEventCursor(jobId, recordId, at)
        handle.jobs.restartWatch(jobId, recordId, at)
        return ok(undefined)
      })
      if (!result.ok) return result
      return ok(view(member, handle, handle.jobs.find(jobId) as JobRow, true, reads))
    },

    /**
     * 「受け取りが要ります」's words for the member now (jobs.md "The acceptance notice"), or null: shown only
     * while that version is still the approved one, the member is its responsible person, and they have not
     * accepted its consent yet — a notice that no longer asks anything is not shown.
     */
    acceptNotice(member: Member, jobId: string, version: number): { name: string; contentChanged: boolean; choosesPlace: boolean } | null {
      const found = visibleJob(member, jobId)
      if (!found || found.job.approvedVersion !== version || found.job.state === 'retired') return null
      const v = found.handle.jobs.version(jobId, version)
      if (!v || v.actingUserId !== member.userId || consentAccepted(found.handle, found.job)) return null
      // A stored version this server cannot read (fail closed): not shown (nothing here could be accepted anyway).
      if (definitionOf(v) === null) return null
      // They had accepted an earlier version as its responsible person: what changed is the content, not who.
      const before = found.job.acceptedVersion === null ? null : found.handle.jobs.version(jobId, found.job.acceptedVersion)
      return {
        name: nameFor(member, found.handle, found.job), contentChanged: before !== null && before.actingUserId === member.userId,
        // The place outside is chosen in the app's 「受け取る」 (a build before it cannot: the notice says to update).
        choosesPlace: definitionOf(v)?.grant.deliverTo !== undefined,
      }
    },

    /**
     * Member proposals (services/job-proposals.ts): does a definition fit `userId`'s rights now (reads every place it
     * names, writes where its deliverables go) — the approval's own check — and is its pinned Skill still as pinned?
     */
    rightsFit(companyId: string, userId: string, definition: JobDefinition): boolean {
      const acting = memberNow(roleOfNow, companyId, userId)
      return acting !== null && fitsRights(companyData.forCompany(companyId), acting, definition)
    },
    skillStillPinned: (companyId: string, definition: JobDefinition) => skillPinned(companyId, definition),
    /**
     * Member proposals of a set watch (4b-4 PR6b): a definition built by the server, pinned and parsed as a save pins and
     * parses it (`definitionFrom`: the department Skills' trees and the run Skill's reasons read now, the responsible person a
     * member) — never saved here.
     */
    pinnedDefinition: (companyId: string, definition: Record<string, unknown>) => definitionFrom(companyId, { definition }),
    /** Does `userId` read every place a definition names now (a shelf Skill's place too)? The view's own hiding rule. */
    readsAllFor(companyId: string, userId: string, definition: JobDefinition): boolean {
      const acting = memberNow(roleOfNow, companyId, userId)
      return acting !== null && readsAll(companyData.forCompany(companyId), acting, definition)
    },

    /**
     * The one job of a business plugin's step started by `when:` (schema 7: services/jobs/step-jobs.ts), written and
     * approved in one step by the owner / admin `by` who chose its responsible person — never through `create` / `update` /
     * `approve`, which refuse schema 7. In one transaction: the step's job read (a retired one is replaced by a new job), the
     * person still a member who `fits` (sees the plugin's records), a new version only when the definition differs from the
     * newest approved one (the same one changes nothing, so a run going on is never stopped by it), the step pointed at the
     * job. A version whose consent differs from what the person accepted asks them to accept it, as an approval does.
     */
    saveStepJob(companyId: string, by: string, at: { pluginId: string; step: string }, definition: JobDefinition, fits: (person: Member) => boolean): Outcome<{ jobId: string; state: JobState }> {
      const handle = companyData.forCompany(companyId)
      const canonical = jobDefinitionCanonical(definition)
      let told: string | null = null
      const result = transactions.run((): Outcome<{ jobId: string; state: JobState }> => {
        const acting = memberNow(roleOfNow, companyId, definition.actingUser)
        if (acting === null) return OWNER_NOT_MEMBER()
        if (!fits(acting)) return STEP_PERSON_OUTSIDE()
        const rights = withinRights(handle, definition)
        if (!rights.ok) return rights
        const now = clock.now()
        const mapped = handle.jobs.stepJob(at.pluginId, at.step)
        const current = mapped ? handle.jobs.find(mapped) : null
        // Who ran it until now (the approved version's person), to tell a hand-over from a new version for the same person.
        const before = current && current.state !== 'retired' && current.approvedVersion !== null ? handle.jobs.version(current.id, current.approvedVersion) : null
        let id: string
        let row: JobVersionRow
        if (!current || current.state === 'retired') {
          id = newJobId(ids.newId().replace(/-/g, '').toLowerCase())
          row = versionRow(id, 1, definition, canonical, by, now)
          handle.jobs.create({
            id, name: definition.name, state: 'draft', actingUserId: definition.actingUser, latestVersion: 1, approvedVersion: null,
            approvedFingerprint: null, acceptedVersion: null, acceptedConsent: null, acceptedPlace: null, pausedReason: null, pausedBy: null, pausedAt: null,
            createdBy: by, createdAt: now, updatedAt: now,
          }, row)
          handle.jobs.setStepJob(at.pluginId, at.step, id)
        } else {
          id = current.id
          const newest = handle.jobs.version(id, current.latestVersion)
          if (newest && newest.fingerprint === sha256(canonical) && current.approvedVersion === newest.version) return ok({ jobId: id, state: current.state })
          row = versionRow(id, current.latestVersion + 1, definition, canonical, by, now)
          handle.jobs.addVersion(row, now)
        }
        const job = handle.jobs.find(id) as JobRow
        const handedOver = before !== null && before.actingUserId !== definition.actingUser
        // A pause the server made because of the person who ran it (they left, lost their rights) ends with the next person,
        // checked just above as the approval checks them; a pause an owner, an admin or the person made stays.
        const liftsPause = handedOver && job.state === 'paused' && JOB_SYSTEM_PAUSE_REASONS.includes(job.pausedReason as JobPauseReason)
        handle.jobs.approve(id, row.version, row.fingerprint, by, now, job.state === 'draft' ? 'active' : job.state)
        if (liftsPause) handle.jobs.resume(id, { pausedReason: job.pausedReason, pausedBy: job.pausedBy, pausedAt: job.pausedAt, approvedVersion: row.version }, 'active', now)
        const state = (handle.jobs.find(id) as JobRow).state
        // What still waits for (or runs as) the person before is never theirs to run any more: held now — a run going on is
        // ended, as a pause ends it — rather than left to expire and tell them (and whoever chose them) that it did not run.
        if (handedOver) deps.occurrenceHolds?.holdDue(companyId, id, 'JOB_VERSION_CHANGED')
        if (row.consentFingerprint !== job.acceptedConsent) {
          const inserted = handle.notifications.insert([{
            id: ids.newId(), userId: row.actingUserId, kind: 'job_accept_needed', recordId: '', recordVersion: 0, action: '', actorId: by, actorKind: 'human',
            dedupeKey: `job_accept_needed:${id}:${row.version}`, createdAt: now, readAt: null,
          }]).length > 0
          if (inserted) told = row.actingUserId
        }
        return ok({ jobId: id, state })
      })
      const person = told as string | null
      if (result.ok && person) { try { deps.noticesChanged?.(companyId, [person]) } catch { /* their own check catches up */ } }
      return result
    },

    /** Retire the job of a plugin's step (its step gone, a company Skill given to it, nobody chosen): it never runs again. */
    retireStepJob(companyId: string, by: string, at: { pluginId: string; step: string }): boolean {
      const handle = companyData.forCompany(companyId)
      return transactions.run(() => {
        const jobId = handle.jobs.stepJob(at.pluginId, at.step)
        const job = jobId ? handle.jobs.find(jobId) : null
        if (!job || !jobId || job.state === 'retired') return false
        handle.jobs.setState(jobId, 'retired', null, by, clock.now())
        // Nothing of it runs any more: what still waits or runs is held now, not left to expire and be told as not run.
        deps.occurrenceHolds?.holdDue(companyId, jobId, 'JOB_VERSION_CHANGED')
        return true
      })
    },

    /** The job's name and state now for a notice the member may read now (owner/admin only), or null. */
    noticeJob(member: Member, jobId: string): { name: string; state: JobRow['state'] } | null {
      if (!hasFullAccess(member.role) || !isJobId(jobId)) return null
      const job = jobsOf(member.companyId).find(jobId)
      return job ? { name: job.name, state: job.state } : null
    },
  }
}

export type JobService = ReturnType<typeof createJobService>
