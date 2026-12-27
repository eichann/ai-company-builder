/**
 * Approval requests with fixed content (承認のお願い, milestone 4 G6, design
 * §1-7 / §3-4 / §4-3 / §4-5; `.claude/rules/approvals.md`).
 *
 * A plugin operation whose policy is `prior` (an update with a prior field, a
 * create that is never automatic) is not refused any more: the request is
 * made instead.
 *   1. `prepareApproval` (plugin-operations.ts) runs every check a direct run
 *      would, reads the outside system's raw value of each property now and builds the
 *      payload; nothing is sent.
 *   2. The payload's canonical text is stored as version 1 of the request's
 *      fixed content (`fixed_payloads`) and the `approval` record is created
 *      through the service writer — one transaction. The approver is resolved
 *      by the server: `self` → the requester, `dept_manager` → a manager of the
 *      department holding the record's folder (the first by id who can read
 *      it; any of them may approve), else an owner / admin; `admin` → an
 *      owner / admin. An identical pending request is not made twice.
 *   3. A person approves through their session (there is no AI or admin-API
 *      route): they qualify (`mayApprove` on the server's own data), give a
 *      reason, send the hash they were shown — it must be the newest
 *      version's — and the request is still pending. Approvals of one request
 *      are serialised here and the state is a compare-and-set, so it is used
 *      once. Then `executeApproved` re-checks everything and sends exactly the
 *      payload's raw values only while the outside system still holds `rawBefore`.
 *      applied → `approved` (+ a 「決めたこと」 by the approver); the outside system or the
 *      settings changed → `stale` (nothing written); a send that failed or
 *      whose answer was lost → `failed` with the operation id (never retried);
 *      anything else (a stop, the plugin off) → refused, still pending.
 *
 * Who reads a request: its requester, the person asked, whoever qualifies to
 * approve it, owners / admins — and only while they may read its folder.
 * Anyone else gets the same 404 as a request that does not exist.
 */
import {
  APPROVER_LABELS, SKILL_PLACED_ACTION, SKILL_SHARE_OPERATION, approvalPayloadCanonical, isPluginOperationPayload, isRecordActionPayload, notAskersOk, okApprover, okApproverWith, skillShareDestination, skillSharePayload, skillShareText, approvalReasonProblem, isSkillSharePayload, skillShareApproverRule,
  type ApprovalPayload, type ApproverSpec, type FixedFile, type PluginApprovalPayload, type RecordActionApprovalPayload, type SkillShareApprovalPayload,
  isDraftReason,
} from '../../shared/core/approvals'
import { MEETING_TYPE } from '../../shared/core/minutes'
import { PRESSED_REASON } from '../../shared/core/prepared-press'
import { parseYen, yenText } from '../../shared/core/money'
import { isSameOrAncestorPath } from '../../shared/core/paths'
import { externalToAcb, writeViews } from '../../shared/core/plugins'
import type { LedgerValue } from '../../shared/core/record-ledger'
import type { FieldDef, TypeDefinition } from '../../shared/core/record-types'
import { newRecordId, RECORD_ID_RE } from '../../shared/core/records'
import { approvalNext, mayWithdraw, parseApprovalState } from '../../shared/core/approval-machine'
import { sourceKey, type Source } from '../../shared/core/source-slots'
import type {
  ApprovalFieldView, ApprovalJoin, ApprovalListItem, ApprovalMaterial, ApprovalPrecedent, ApprovalRequested, ApprovalState, ApprovalView, MySkillAsk, SameAsResult, SimilarRecords, SimilarRequest,
  SkillShareFiles,
} from '../../shared/types/approvals'
import { alreadyRequestedText, CONTENT_CHANGED_TEXT, JOIN_CHANGED_TEXT, SIMILAR_MAX, STATE_UNNAMED } from '../../shared/types/approvals'
import type { PluginFieldValue, PluginOperationRecordView } from '../../shared/types/plugins'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { RecordAccessRow, RecordAudience, RecordRow } from '../ports/records'
import type { HeldInWrite, Transactions } from '../ports/transactions'
import { hashCanonical as fixedHash } from '../lib/content-hash'
import { logError, logId, logCode } from '../lib/error-log'
import { memberNow, type Member } from './access'
import type { FixedPayloadService } from './fixed-payloads'
import { approveShown, approvedText } from './approved-content'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import type { ActivePlugin } from './plugins'
import { BY_PLACE, readsRecordNow, recordReader } from './record-access'
import type { ConcernedReading } from './record-access'
import { askersNamed, nobodyElseText, ownOkText } from '../../shared/core/ok-askers'
import { askersOfPayload, concernedReadingOf, createApprovalAccess, createSourceOf, roleOfSpec, storedApprover, type Standing, type ApprovalAccess, type ApprovalFacts, type ApprovalRoleHolders } from './approval-access'
import { actorGone, audienceOfSources, credentialGone, type ActorInput, type ServiceRecordWriter, type ServiceWriteFailed } from './record-engine'
import { currentTypes, ensureCoreTypes } from './record-index'
import { RECORD_NOT_FOUND, RECORDS_DISABLED } from './records'
import { titleWords } from './plugins'
import { createJoinOf, type CreateJoin, type MeetingJoinPort, type ReadersOf } from './create-join'
import { createSourceSlots, type SourceSlots } from './source-slots'
import type { OutsideWords } from './outside-words'
import { implementsInterface } from '../../shared/core/record-types'
import type { Role } from '../../shared/core/roles'
import { storedWriteOutcome } from '../../shared/core/send-outcome'
import { canonicalJson } from '../../shared/core/fixed-content'
import { RULE_NOT_MET, okNeededBy } from '../../shared/core/type-rules'
import { approvalGlance, isLinkChange, isStateChange } from '../../shared/core/approval-glance'
import { RECORD_TITLE_CHANGE } from '../../shared/core/record-ledger'
import { createRunCorrections } from './prepared-press'

const TYPE = 'approval'
/** 「決めたこと」's reason when the approver left the request's draft as it was and the record is read by fewer people. */
const DRAFT_REASON_KEPT_ON_CARD = 'お願いに書かれた理由のまま承認しました。その理由は、承認のお願いに残っています。'
export const APPROVAL_NOT_FOUND = { error: '承認のお願いが見つかりません', code: 'APPROVAL_NOT_FOUND' }
/** Refusing an approver who cannot see the record — never naming the place (like ASSIGNEE_CANNOT_READ). */
/** Approving a request about a record the approver no longer reads (its values are not shown to them). */
export const TARGET_UNREADABLE = { error: '対象の記録を読めないので、承認できません。依頼した人に確かめてください', code: 'TARGET_UNREADABLE' }
export const APPROVER_CANNOT_READ = { error: '承認する人がこの記録を見られないため、お願いできません。管理者に相談してください。', code: 'APPROVER_CANNOT_READ' }
/** The ledger note when a create is found to be the same as an existing record (never names it: the link holds it). */
export const SAME_AS_NOTE = 'すでにある記録と同じため、作りませんでした'
/** Codes of executeApproved meaning "what was approved no longer matches": the request is used up as stale. */
export const STALE_CODES: ReadonlySet<string> = new Set(['CHANGED_OUTSIDE', 'APPROVAL_STALE', 'VERSION_CONFLICT', 'ACCOUNT_CHANGED', 'NOT_LINKED'])
const LIST_MAX = 50
const PRECEDENTS_SHOWN = 5
const SCAN_MAX = 2000
/**
 * A create from a source that was settled: made (or tried), sent back, or ended (「同じもの」, withdrawn). A run nobody asked
 * for never asks it again; the person asks in a consultation, from the screen, or by 「直す」. `stale` is no one's decision.
 */
const SETTLED_STATES: readonly ApprovalState[] = ['approved', 'failed', 'sent_back', 'withdrawn']
const SOURCE_SETTLED = {
  error: '同じ会議からの案は、もう決まっています。自動では出し直しません。何も作っていません。出し直すのは、本人に頼まれた時だけです。別の話なら、その題を結果に書いて本人に知らせてください', code: 'SOURCE_SETTLED',
} as const
/** A step that began by itself, whose request someone else would have to approve: never shown to them before its person has seen it. */
const NOT_THEIRS_TO_CONFIRM = {
  error: 'この案を確かめて決めるのが本人ではないため、自動では頼みません。何も作っていません。案の中身を結果に書いて、本人に知らせてください', code: 'NOT_THEIRS_TO_CONFIRM',
} as const
/** Rows per page of the lookup by a Skill's destination (read to the end). */
const DESTINATION_PAGE = 200

/** The approval cards the caller's app shows (`APPROVAL_KINDS_HEADER`): none named = an app from before them. */
/**
 * One approval request about a record, as a plugin's screen may be told of it (`approvals.status`, through the door):
 * what was asked (the fields and the values asked, never the values before), who it waits for, how it ended.
 * The member ids are names to the door, never shown as ids.
 */
export interface RecordApprovalLine {
  id: string
  /** The plugin's operation, or the action an OK was asked for (`records.request_ok`), without the plugin's id. */
  operation: string
  state: ApprovalState
  askedAt: string
  requestedBy: string
  /** The fields asked and the value asked for each (a create of a record has none: it is not about one). */
  asked: Array<{ field: string; after: string | number | boolean | null }>
  /** While pending: who may approve it now by its rule (a role's holders, else the person asked). Empty otherwise. */
  waitingFor: string[]
  /** Pending, but the record, its rules or the plugin changed since an action's OK was asked: approving it writes nothing, it must be asked again. */
  outdated?: true
  outcome: { by: string; at: string; note: string | null } | null
}
/** At most this many requests about one record are told. */
const RECORD_APPROVALS_MAX = 50

export interface ApprovalKinds { skillShare: boolean }
const NO_KINDS: ApprovalKinds = { skillShare: false }

/** 「管理する人に頼む」's refusals (approvals.md "Skills asked to be shared"). */
/** A request whose write needs an `ok_by` OK, pressed from an app whose card does not show the OK's reasons. */
export const OK_NEEDS_APP = { code: 'OK_NEEDS_APP', error: 'このお願いは、OK が要る理由を確かめてから押すものです。アプリを新しくしてから承認してください。' }
export const SKILL_ASK_NEEDS_APP = { code: 'SKILL_ASK_NEEDS_APP', error: 'この Skill のお願いは、アプリを新しくしてから「承認して置く」で承認してください。' }
export const SKILL_ASK_SUPERSEDED = { code: 'SKILL_ASK_SUPERSEDED', error: 'この Skill には、あとから頼まれた別の中身が承認されています。この中身は置きません。' }
/** An OK request is for an action alone: no files, decision or OK statement of its own (they wait on more than the write). */
export const OK_REQUEST_PLAIN = { code: 'OK_REQUEST_PLAIN', error: 'OK のお願いには、ファイル・つながり・判断の材料は付けられません。値の変更だけでお願いしてください。' }
export const OK_REQUEST_PRIVATE = { code: 'OK_REQUEST_PRIVATE', error: '見られる人を決めた記録では、OK をお願いできません。見られる人の中で相談してください。' }
export const OK_REQUEST_STALE = { code: 'APPROVAL_STALE', error: 'お願いした後に中身や決まりが変わったため、このお願いでは変えていません。もう一度お願いしてください。' }
/**
 * The file changed after the request, answered to an approver who sees every file it keeps (else the sentence above,
 * which names none). Never kept in the 経緯: others who read the request may not see the file.
 */
export const OK_REQUEST_FILE_CHANGED = 'お願いの後に、付いているファイルが変わったか、移されました。何も変えていません。いまの中身で、もう一度お願いが必要です。'
/** Never of a file: the approver may not see the one it is about. */
export const OK_REQUEST_UNCHECKED = { code: 'OK_REQUEST_UNCHECKED', error: 'お願いの中身を、いまは確かめられませんでした。何も変えていません。少し待ってから、もう一度押してください。' }
export const OK_REQUEST_UNCHECKABLE = { code: 'OK_REQUEST_UNCHECKABLE', error: 'お願いの中身を確かめられないため、何も変えていません。お願いした人に、もう一度お願いしてもらってください。' }
/** On the card: a file the viewer sees whose version the request does not keep. */
export const OK_REQUEST_FILES_NOT_KEPT = '付いているファイルが、お願いの後に変わっていないかは確かめられません。開いて確かめてから押してください'
export const OK_NOT_NEEDED = { code: 'OK_NOT_NEEDED', error: 'この変更に OK は要りません。そのまま変えられます。' }
export const SKILL_ASK_PLACED = { code: 'SKILL_ASK_PLACED', error: 'この Skill はもう置いてあります。' }

/** What the approvals service needs of the plugin operations (services/plugins/plugin-operations.ts, the approval seam). */
export interface ApprovalOperations {
  run(member: Member, actor: ActorInput, pluginId: string, recordId: string, operation: string, body: unknown): Promise<Outcome<unknown>>
  createRecord(member: Member, actor: ActorInput, pluginId: string, operation: string, body: unknown): Promise<Outcome<unknown>>
  prepareApproval(member: Member, actor: ActorInput, pluginId: string, recordId: string | null, operation: string, input: unknown):
    Promise<Outcome<{ payload: PluginApprovalPayload; approver: ApproverSpec; folder: string | null; standsInFor: readonly string[]; still: () => string | null }>>
  /** The audience a record the plugin makes is in now (records.md "Audiences"); null = none. */
  newRecordAudience(companyId: string, pluginId: string): RecordAudience | null
  executeApproved(approver: Member, requestedFor: { userId: string; onBehalfOf: string | null; actorKind: 'human' | 'ai'; conversationId: string | null; source?: string | null; approvalId?: string | null; reason?: string | null },
    payload: PluginApprovalPayload, reason: string, approverNow?: () => boolean, approvedOnBehalfOf?: string | null, rulesAsAsked?: () => boolean, newLinks?: () => Record<string, string[]>): Promise<Outcome<PluginOperationRecordView>>
  similarRecords(member: Member, pluginId: string, operation: string, input: { title: string; meetingId: string | null }): Promise<Outcome<SimilarRecords>>
}

/** What an action would write, with every check of a write made (the engine's `planAct`): what an OK request fixes. */
export interface PlannedAction {
  type: string
  version: number
  typeVersion: number | null
  /** The absent member the one asking stands in for, if any. */
  onBehalfOf: string | null
  before: Record<string, LedgerValue>
  after: Record<string, LedgerValue>
  changes: Array<{ field: string; before: LedgerValue; after: LedgerValue }>
  /** Waits on files, a decision or an OK statement: never an OK request's. */
  waits: boolean
  /** The rules whose OK (`ok_by`) it needs. */
  okNeeded: Array<{ rule: string; by: string; label: string; say: string }>
  /** What else it breaks even with those OKs: the refusal the write would get. */
  rest: Refusal | null
}

export interface ApprovalDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  writer: ServiceRecordWriter
  fixed: FixedPayloadService
  operations: ApprovalOperations
  /** 「決めたこと」 after an approval (services/decisions.ts). */
  decisions: { record(member: Member, actor: ActorInput, body: unknown): Promise<Outcome<unknown>> }
  /** 「使う機能」 決めたこと is on: off, an approval leaves no 「〇〇を承認」 decision (records.md "Features on and off"). Absent → on. */
  decisionsOn?: (companyId: string) => boolean
  roleOf: (companyId: string, userId: string) => Role | null
  /** Owners and admins of the company (member ids). */
  admins: (companyId: string) => string[]
  managedFolders: (companyId: string, userId: string) => string[]
  /** The absent members this member covers today (services/absences.ts); none without it. */
  actsFor?: (companyId: string, userId: string) => string[]
  /** The plugin as installed (labels, mapping) even while stopped; null when unknown. Display only. */
  plugin: (companyId: string, pluginId: string) => Promise<ActivePlugin | null>
  /** Who reads a record, made or not yet (services/viewers.ts `ofRow`); absent: an approved create joins nothing. */
  readersOf?: ReadersOf
  /** The sentences naming the outside system a plugin reaches (`plugins.outsideWordsFor`): a stale request's text. */
  outsideWords: (companyId: string, pluginId: string) => OutsideWords
  /** 出どころ (services/source-slots.ts): a create's source and the pending requests on it the requester may see (default: over `companyData`). */
  slots?: SourceSlots
  /** A member's display name (「すでに〇〇さんがお願いを出しています」); none → 「ほかの人」. */
  memberName?: (companyId: string, userId: string) => string | null
  /** Who reads a request (services/approval-access.ts; default: built over these deps). Composition shares one with every other road. */
  access?: ApprovalAccess
  /** The one rule every road reads concerned records by (composition's, with who reads a sent mail); built here without it. */
  concerned?: ConcernedReading
  /**
   * An OK request's action on a record (record-engine/act.ts): what it would write with every check of `act`, and the
   * approved write itself — the one call that hands the engine an OK (`approved`). Absent: no OK requests.
   */
  actions?: {
    plan(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown): Promise<Outcome<PlannedAction>>
    act(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown, held: HeldInWrite<Refusal>, approved: { okGiven: ReadonlySet<string>; changes: RecordActionApprovalPayload['changes'] }): Promise<Outcome<unknown>>
  }
  /** The files a record links (the record engine's rule of 「見てもらう」): an OK request keeps their versions and compares them at the press. */
  linkedFiles: {
    keep(member: Member, recordId: string): Promise<FixedFile[]>
    compare(member: Member, recordId: string, kept: readonly FixedFile[]): Promise<'same' | 'changed' | 'cannot-open' | 'unchecked'>
    /** Whether a file the viewer sees on the record has no version kept. */
    notKept(viewer: Member, recordId: string, kept: readonly FixedFile[] | undefined): boolean
  }
  /**
   * What this member is shown now of a request's own words (the record engine's `requestWords`): its values, its meeting's
   * title, the quote it rests on, the reason written with it. The one rule of the card, the lists and 経緯, so what is
   * hidden on one is hidden on the others. Asked anew for each answer, after its awaits.
   */
  requestWords(member: Member): (approvalId: string) => { words: boolean; meeting: boolean; quote: boolean; reason: boolean }
  /** The business plugin that owns an ACB type (null: none). */
  typeOwner?: (companyId: string, type: string) => string | null
  /** A business plugin's label as the company installed it (the card's `systemLabel`); null when unknown. */
  pluginLabel?: (companyId: string, pluginId: string) => string | null
}

interface Loaded extends ApprovalFacts {
  row: RecordRow
  state: ApprovalState
  version: number
  /** The record the operation is on (from the fixed payload; null for a create). */
  about: string | null
  /** The meeting it came from (its `meeting` link). */
  meeting: string | null
}

/** A type rule as written (`when`, `need`, `ok_by`, `say`): an OK request is for that rule, not for its name. */
const ruleHash = (def: TypeDefinition, rule: string): string => fixedHash(canonicalJson(def.rules?.[rule] ?? null))
const byRule = (x: { rule: string }, y: { rule: string }): number => (x.rule < y.rule ? -1 : x.rule > y.rule ? 1 : 0)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const notFound = () => refuse('not-found', APPROVAL_NOT_FOUND.error, { code: APPROVAL_NOT_FOUND.code })
const notRequester = () => refuse('forbidden', '取り下げられるのは、お願いした人だけです', { code: 'NOT_REQUESTER' })
const str = (v: LedgerValue | undefined): string | null => (typeof v === 'string' ? v : null)

/** Who a person field names when no name can be told (not, or no longer, a member): never their id (records-table.ts too). */
export const PERSON_UNNAMED = 'メンバー'

/**
 * A value as people read it: a choice by its label, yes / no, money in yen (「1,500,000円」), a person by name
 * (`nameOf`: a member's name, null when not one now → 「メンバー」), （空）.
 */
export function shownValue(v: PluginFieldValue | undefined, def?: FieldDef, nameOf?: (userId: string) => string | null): string {
  if (v === undefined || v === null || v === '') return '（空）'
  if (def?.kind === 'person' && typeof v === 'string') return nameOf?.(v) ?? PERSON_UNNAMED
  const yen = def?.money ? parseYen(v) : null
  if (yen !== null) return yenText(yen)
  if (typeof v === 'boolean') return v ? 'はい' : 'いいえ'
  if (typeof v === 'string' && def?.optionLabels && Object.prototype.hasOwnProperty.call(def.optionLabels, v)) return def.optionLabels[v]
  if (typeof v === 'number') return v.toLocaleString('ja-JP')
  return String(v)
}

/** The kinds whose value the card shows as it is when a rule speaks of it unchanged (type-rules.ts compares only these). */
const STEADY_SHOWN_KINDS: readonly FieldDef['kind'][] = ['number', 'boolean', 'choice', 'date', 'text']

/** Money with a number before and after: the difference as money with its sign (「+150,000円」「−150,000円」), else null. */
export function moneyDiffShown(before: PluginFieldValue, after: PluginFieldValue, def?: FieldDef): string | null {
  if (!def?.money) return null
  const [b, a] = [parseYen(before), parseYen(after)]
  if (b === null || a === null || a === b) return null
  const diff = parseYen(Math.abs(a - b))
  return diff === null ? null : `${a > b ? '+' : '−'}${yenText(diff)}`
}

/** The change in percent of two numbers (one decimal), or null. */
export function changePercent(before: PluginFieldValue, after: PluginFieldValue): number | null {
  if (typeof before !== 'number' || typeof after !== 'number' || before === 0) return null
  return Math.round(((after - before) / Math.abs(before)) * 1000) / 10
}

/** Who holds a business role (plan C3; services/plugins/plugin-roles.ts), bound by the plugins lane. */
export type { ApprovalRoleHolders } from './approval-access'
export { createSourceOf } from './approval-access'

/** A request as a list reads it (`glance`): the facts a card's press is decided by, without the card. */
export interface ApprovalGlance {
  id: string
  state: ApprovalView['state']
  pluginId: string
  operation: string
  hash: string
  viewerMayApprove: boolean
  approver: string | null
  outcome: { by: string; resultOperationId: string | null } | null
}

/** The plugins' steps, as a request asks them (`useSteps`). */
export interface ApprovalSteps {
  callOf(member: Member, actor: ActorInput): { asked: boolean; inRun: boolean; unpressed: boolean }
  /** Inside the press's transaction. */
  pressed(member: Member, by: { runId: string | null; pluginId: string; recordId: string | null }): void
}

export function createApprovalService(deps: ApprovalDeps) {
  const { companyData, writer, fixed, operations } = deps
  const slots = deps.slots ?? createSourceSlots({ companyData })
  const access = deps.access ?? createApprovalAccess({ companyData, fixed, managedFolders: deps.managedFolders, actsFor: deps.actsFor })
  /** Every reader of other records here also reads approval requests by the one rule (precedents, similar requests). */
  const concerned = deps.concerned ?? concernedReadingOf(companyData, access)
  // 「直す」: nothing of a set being corrected is approved, and a correction's request takes the place of the set's.
  const corrections = createRunCorrections({ companyData, reads: (m, row) => readsRecordNow(companyData.forCompany(m.companyId), m, row.id, deps.roleOf, concerned), nowMs: () => deps.clock.nowMs() })
  /** Bound once by composition (`useMeetings`); without it neither 「同じ」 nor an approved create links the meeting. */
  let meetings: MeetingJoinPort | null = null
  /**
   * What the plugins' steps tell (bound once by composition, `useSteps`, plugin-steps.ts): whether an AI's call was
   * asked for by a person, is made by a run and is on work nobody pressed for yet, and that a person pressed what a run brought. Without it, a call in a run is one nobody asked for.
   */
  let steps: ApprovalSteps = { callOf: (_m, actor) => (actor.kind === 'ai' && !!actor.runId ? { asked: false, inRun: true, unpressed: true } : { asked: true, inRun: false, unpressed: false }), pressed: () => {} }
  const locks = new Map<string, Promise<unknown>>()

  /** One approve / send back / withdraw of a request at a time inside this server. */
  async function serialised<T>(key: string, run: () => Promise<T>): Promise<T> {
    const before = locks.get(key) ?? Promise.resolve()
    const mine = before.catch(() => undefined).then(run)
    locks.set(key, mine)
    try { return await mine } finally { if (locks.get(key) === mine) locks.delete(key) }
  }

  /** The department folder holding a place (the deepest), or null. */
  function departmentOf(handle: CompanyData, folder: string | null): { id: string; folder: string } | null {
    if (folder === null || folder === '') return null
    const hits = handle.departments.folders().filter(d => isSameOrAncestorPath(d.folder.normalize('NFC'), folder.normalize('NFC')))
    hits.sort((a, b) => b.folder.length - a.folder.length)
    return hits[0] ? { id: hits[0].id, folder: hits[0].folder } : null
  }

  /** A company member as their membership says now (their role read again), else null. */
  function memberAsNow(companyId: string, userId: string): Member | null {
    const role = deps.roleOf(companyId, userId)
    return role === null ? null : { companyId, userId, role }
  }

  function canReadPlace(companyId: string, handle: CompanyData, userId: string, row: RecordAccessRow): boolean {
    const m = memberAsNow(companyId, userId)
    return m !== null && recordReader(m, handle.scopes.listWithRules(), BY_PLACE).record(row)
  }

  /** Whether `member` qualifies to approve this request (themselves or as an absentee's delegate: approval-access.ts). */
  const standing = (member: Member, a: Loaded): Standing => access.standing(member, a)
  const qualifies = (member: Member, a: Loaded): boolean => standing(member, a).ok

  /** Whether the caller's app can show this request's card (a Skill asked to be shared: only an app that says so). */
  const shown = (a: Loaded, kinds: ApprovalKinds): boolean => kinds.skillShare || a.fields.operation !== SKILL_SHARE_OPERATION

  /** An approved Skill's files are handed out to place only while it is neither placed nor superseded. */
  function placeable(companyId: string, a: Loaded, p: SkillShareApprovalPayload): Refusal | null {
    const status = skillShareStatus(companyId, a, p)
    if (status.placed) return refuse('conflict', SKILL_ASK_PLACED.error, { code: SKILL_ASK_PLACED.code })
    if (status.superseded) return refuse('conflict', SKILL_ASK_SUPERSEDED.error, { code: SKILL_ASK_SUPERSEDED.code })
    return null
  }

  function parse(companyId: string, handle: CompanyData, row: RecordRow): Loaded | null {
    const s = handle.records.states([row.id])[0]
    // A word that is not a request's state is no request (the database refuses writing one: approval-machine.ts).
    const state = s ? parseApprovalState(s.state) : null
    const facts = s && state ? access.factsOf(handle, row) : null
    if (!s || !state || !facts) return null
    const links = handle.records.linksFrom([row.id])
    return {
      ...facts, row, state, version: s.version,
      // The record is the payload's (the `bundle` link holds it only when it is a まとまり).
      about: pluginPayloadOf(companyId, row.id)?.payload.record?.id ?? actionPayloadOf(companyId, row.id)?.payload.record.id ?? null,
      meeting: links.find(l => l.name === 'meeting')?.targetId ?? null,
    }
  }

  /**
   * The request, when `member` may read it (else null: the same as one that does not exist).
   * `reading`: looking at it (the card, the list) — then also a pending-or-done create of a record
   * whose source the member reads, in a place they read (the same people a merged request is told
   * of: "One pending create per source"); acting on it stays with the requester and approvers.
   */
  function load(member: Member, id: string, reading = false): Loaded | null {
    const handle = companyData.forCompany(member.companyId)
    if (typeof id !== 'string' || !RECORD_ID_RE.test(id)) return null
    const row = handle.records.byIds([id])[0]
    if (!row || row.type !== TYPE || row.removedAt !== null) return null
    // The place first, then the request's people — the one rule every road asks (approval-access.ts).
    if (!recordReader(member, handle.scopes.listWithRules(), BY_PLACE).record(row)) return null
    const a = parse(member.companyId, handle, row)
    return a && access.involves(member, handle, row.id, a, reading) ? a : null
  }

  /**
   * Requests in one of `states` of the same operation creating a record from the same source, made by
   * anyone, that `member` may read — the place of the request and the source (`slots.heldBy`) —
   * oldest first; never one of `except` (what a correction's request takes the place of). Synchronous: run in the same stretch as the insert it decides.
   */
  function requestsOnSource(member: Member, operation: string, source: Source, states: readonly ApprovalState[], except: readonly string[]) {
    const handle = companyData.forCompany(member.companyId)
    const key = sourceKey(source)
    const rows = handle.records.candidates({ types: [TYPE], states: [...states], fields: [{ name: 'operation', values: [operation] }] }, SCAN_MAX)
    const claims = handle.records.byIds(rows.map(r => r.id).filter(id => !except.includes(id))).flatMap(r => {
      const fp = pluginPayloadOf(member.companyId, r.id)
      const s = fp ? createSourceOf(fp.payload) : null
      if (!s || sourceKey(s) !== key) return []
      const by = str(parse(member.companyId, handle, r)?.fields.requested_by ?? null) ?? ''
      return [{ recordId: r.id, by, at: r.createdAt }]
    })
    return slots.heldBy(member, source, claims)
  }

  /**
   * Other pending creates of the same operation the viewer may read, from the same source or with a
   * word of the title in common (「似ている取引」: two people asking for the same new deal).
   */
  function similarRequests(viewer: Member, a: Loaded, payload: PluginApprovalPayload): SimilarRequest[] {
    const handle = companyData.forCompany(viewer.companyId)
    const op = str(a.fields.operation)
    if (!op || !payload.create) return []
    const source = createSourceOf(payload)
    const words = titleWords(payload.create.title)
    const rows = handle.records.candidates({ types: [TYPE], states: ['pending'], fields: [{ name: 'operation', values: [op] }] }, SCAN_MAX)
    const out: SimilarRequest[] = []
    for (const r of rows) {
      if (r.id === a.row.id) continue
      const other = load(viewer, r.id, true)
      const fp = other ? pluginPayloadOf(viewer.companyId, r.id) : null
      if (!other || !fp?.payload.create || fp.payload.record !== null) continue
      const otherSource = createSourceOf(fp.payload)
      const sameSource = !!source && !!otherSource && sourceKey(source) === sourceKey(otherSource)
      const title = fp.payload.create.title
      if (!sameSource && !words.some(w => title.normalize('NFC').includes(w))) continue
      out.push({ approvalId: r.id, title, requestedBy: other.requestedBy, createdAt: other.row.createdAt, sameSource })
    }
    out.sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0))
    return out.slice(0, SIMILAR_MAX)
  }

  function payloadOf(companyId: string, id: string): { payload: ApprovalPayload; hash: string; version: number } | null {
    const row = fixed.current(companyId, 'approval', id)
    if (!row || row.canonical === null) return null
    try { return { payload: JSON.parse(row.canonical) as ApprovalPayload, hash: row.hash, version: row.version } } catch { return null }
  }

  /** A plugin operation's fixed content (null for a Skill asked to be shared: it has no record, source or fields). */
  function pluginPayloadOf(companyId: string, id: string): { payload: PluginApprovalPayload; hash: string; version: number } | null {
    const fp = payloadOf(companyId, id)
    return fp && isPluginOperationPayload(fp.payload) ? { ...fp, payload: fp.payload } : null
  }

  /** An OK request's fixed content (an action on a record of an ACB type), or null. */
  function actionPayloadOf(companyId: string, id: string): { payload: RecordActionApprovalPayload; hash: string; version: number } | null {
    const fp = payloadOf(companyId, id)
    return fp && isRecordActionPayload(fp.payload) ? { ...fp, payload: fp.payload } : null
  }

  /** The record type (for labels): the record's own, else the plugin's type of the object. */
  function typeOf(handle: CompanyData, recordId: string | null, plugin: ActivePlugin | null, object: string): TypeDefinition | null {
    const types = currentTypes(handle.records)
    if (recordId) {
      const row = handle.records.byIds([recordId])[0]
      if (row) return types.get(row.type)?.definition ?? null
    }
    const name = plugin?.manifest.objects[object]?.recordType
    return name ? types.get(name)?.definition ?? plugin?.types[name] ?? null : null
  }

  /** The card's values for this viewer's company: a person field by the member's name. */
  const shownFor = (companyId: string) => (v: PluginFieldValue | undefined, f?: FieldDef) => shownValue(v, f, id => deps.memberName?.(companyId, id) ?? null)

  function fieldViews(payload: PluginApprovalPayload, def: TypeDefinition | null, shown: ReturnType<typeof shownFor>): ApprovalFieldView[] {
    return payload.changes.map(c => {
      const f = def?.fields[c.field]
      return {
        field: c.field, label: f?.label ?? c.field, before: c.before, after: c.after,
        beforeShown: shown(c.before, f), afterShown: shown(c.after, f), changePercent: changePercent(c.before, c.after),
        // On top: money (a connector's operation names no rule, state or link of ACB's).
        mark: f?.money ? 'money' : null, diffShown: moneyDiffShown(c.before, c.after, f),
      }
    })
  }

  /** The first ledger entry (create): who asked — a person or their AI — and from which consultation. */
  function requestOrigin(handle: CompanyData, id: string) {
    const entries = handle.records.ledger(id)
    const first = entries.find(e => e.version === 1)
    // A Skill's placement (no state change) is not the request's outcome: the decision before it is.
    const last = entries.filter(e => e.action !== SKILL_PLACED_ACTION).at(-1)
    return { first, last }
  }

  /** Earlier approvals of the same operation and field(s) in the same department, as far as the viewer may read (counts too). */
  function precedents(viewer: Member, handle: CompanyData, a: Loaded, payload: PluginApprovalPayload, def: TypeDefinition | null): ApprovalView['precedents'] {
    const dept = departmentOf(handle, a.row.folder)
    if (!dept) return { total: 0, items: [] }
    // Each earlier request by the one rule of who reads it (its people, not only its folder: review #2) — counts too.
    const reader = recordReader(viewer, handle.scopes.listWithRules(), concerned)
    const op = str(a.fields.operation)
    if (!op) return { total: 0, items: [] }
    const mine = new Set(payload.changes.map(c => c.field))
    const candidates = handle.records.candidates({ types: [TYPE], states: ['approved', 'sent_back'], fields: [{ name: 'operation', values: [op] }] }, SCAN_MAX)
      .filter(c => c.id !== a.row.id && reader.record(c))
    const rows = handle.records.byIds(candidates.map(c => c.id))
      .filter(r => r.removedAt === null && departmentOf(handle, r.folder)?.id === dept.id)
    const payloads = new Map(fixed.currentOf(viewer.companyId, 'approval', rows.map(r => r.id)).map(p => [p.ownerId, p]))
    const items: Array<ApprovalPrecedent & { sortAt: string }> = []
    const told = deps.requestWords(viewer)
    for (const r of rows) {
      const p = parse(viewer.companyId, handle, r)
      const fp = payloads.get(r.id)
      if (!p || !fp || fp.canonical === null) continue
      let earlier: PluginApprovalPayload
      try { earlier = JSON.parse(fp.canonical) as PluginApprovalPayload } catch { continue }
      const shared = earlier.changes.filter(c => mine.has(c.field) || mine.size === 0)
      if (mine.size > 0 && shared.length === 0) continue
      // The record it was about must be readable too; else it is not shown (and not counted).
      const aboutRow = p.about ? handle.records.byIds([p.about])[0] : undefined
      if (p.about && (!aboutRow || aboutRow.removedAt !== null || !reader.record(aboutRow))) continue
      const { last } = requestOrigin(handle, r.id)
      let nowShown: ApprovalPrecedent['nowShown'] = null
      if (aboutRow && shared.length > 0) {
        const s = handle.records.states([aboutRow.id])[0]
        let now: Record<string, LedgerValue> = {}
        try { now = s ? JSON.parse(s.fields) as Record<string, LedgerValue> : {} } catch { now = {} }
        nowShown = shared.map(c => ({ label: def?.fields[c.field]?.label ?? c.field, shown: shownFor(viewer.companyId)((now[c.field] ?? null) as PluginFieldValue, def?.fields[c.field]) }))
      }
      items.push({
        approvalId: r.id, at: last?.at ?? r.updatedAt, sortAt: last?.at ?? r.updatedAt, state: p.state,
        fields: shared.map(c => ({ label: def?.fields[c.field]?.label ?? c.field, beforeShown: shownFor(viewer.companyId)(c.before, def?.fields[c.field]), afterShown: shownFor(viewer.companyId)(c.after, def?.fields[c.field]) })),
        reason: last ? decidersNote(last.note, p, told(r.id).reason) : null, nowShown,
      })
    }
    items.sort((x, y) => (x.sortAt < y.sortAt ? 1 : x.sortAt > y.sortAt ? -1 : 0))
    return { total: items.length, items: items.slice(0, PRECEDENTS_SHOWN).map(({ sortAt: _s, ...rest }) => { void _s; return rest }) }
  }

  /** References shown with the request, re-checked for the viewer each time (an unreadable one is left out, as if it did not exist). */
  function materials(viewer: Member, handle: CompanyData, a: Loaded, payload: PluginApprovalPayload): ApprovalMaterial[] {
    const reader = recordReader(viewer, handle.scopes.listWithRules())
    const out: ApprovalMaterial[] = []
    const ids = [...new Set([payload.record?.id, a.meeting ?? payload.basis?.meetingId].filter((x): x is string => typeof x === 'string' && RECORD_ID_RE.test(x)))]
    for (const r of handle.records.byIds(ids)) {
      if (r.removedAt !== null || !reader.record(r)) continue
      const isMeeting = r.type === MEETING_TYPE
      out.push({ kind: isMeeting ? 'meeting' : 'record', recordId: r.id, title: r.title, version: !isMeeting && payload.record?.id === r.id ? payload.record.version : null })
    }
    return out
  }

  /**
   * Whether an OK request is still about what is there: the record's type, the plugin as installed, each rule as written.
   * The record's version is not asked here: the write's `expectedVersion` (the version asked about) is the one check of
   * it, and its conflict marks the request stale as this does.
   */
  function actionAsAsked(handle: CompanyData, payload: RecordActionApprovalPayload): boolean {
    const row = handle.records.byIds([payload.record.id])[0]
    if (!row || row.removedAt !== null || row.type !== payload.record.type || (row.typeVersion ?? null) !== payload.record.typeVersion) return false
    const install = handle.plugins.install(payload.plugin.id)
    if (!install || !install.enabled || install.version !== payload.plugin.version || install.fingerprint !== payload.plugin.fingerprint) return false
    const def = currentTypes(handle.records).get(row.type)?.definition
    return !!def && payload.rules.every(r => def.rules?.[r.rule]?.okBy === r.by && ruleHash(def, r.rule) === r.hash)
  }

  /** Whether the member reads this live record now (the record a request is about). */
  function readsNow(member: Member, handle: CompanyData, recordId: string): boolean {
    const row = handle.records.byIds([recordId])[0]
    return !!row && row.removedAt === null && recordReader(member, handle.scopes.listWithRules()).record(row)
  }

  /**
   * What a card without its content says of why: the record is there and the member does not read it now, or it is gone
   * (a removed record is none to `byIds`; the fixed content named a real one). Nothing of the record is told either way.
   */
  function hiddenMark(handle: CompanyData, recordId: string): Pick<ApprovalView, 'contentHidden' | 'recordGone'> {
    const there = handle.records.byIds([recordId]).some(r => r.removedAt === null)
    return { contentHidden: true, ...(there ? {} : { recordGone: true as const }) }
  }

  type WordsShown = ReturnType<ReturnType<ApprovalDeps['requestWords']>>
  /** Its quote is there and kept from who does not read the meeting (a request whose record they do not read says that instead). */
  const basisLeftOut = (payload: PluginApprovalPayload, told: WordsShown): boolean => told.words && !told.quote && !!payload.basis?.quote
  /** They are shown no reason and an AI's is kept from them: none is asked of them to approve. */
  const reasonLeftOut = (a: Loaded, payload: PluginApprovalPayload | undefined, told: WordsShown): boolean =>
    told.words && !told.reason && (str(a.fields.reason) !== null || !!payload?.basis?.quote)

  /** The decider's reason on the card: their own words always; the request's draft left as it was, by the draft's rule. */
  const decidersNote = (note: string, a: Loaded, shows: boolean): string | null =>
    (!note || (!shows && isDraftReason(note, a.fields.reason)) ? null : note)

  /**
   * What approving this create joins for `member` (create-join.ts), judged on `made` when the record is there, else on
   * the row the writer would give it (its mapped folder and the plugin's audience).
   */
  function joinOf(member: Member, payload: PluginApprovalPayload, plugin: ActivePlugin | null, made?: RecordRow): CreateJoin | null {
    const meetingId = payload.basis?.meetingId
    if (!meetings || !deps.readersOf || !plugin || !payload.create || payload.record !== null || !meetingId || !RECORD_ID_RE.test(meetingId)) return null
    const handle = companyData.forCompany(member.companyId)
    const type = typeOf(handle, null, plugin, payload.object)
    if (!type) return null
    const at = deps.clock.now()
    const row: RecordRow = made ?? {
      id: 'new', type: type.name, typeVersion: type.version, scopeId: null, path: null, folder: plugin.mapping.objects[payload.object]?.visibleToFolder ?? null,
      personalOwner: null, members: null, audience: operations.newRecordAudience(member.companyId, payload.plugin.id), typeAudience: null,
      title: payload.create.title, summary: '', createdAt: at, updatedAt: at, removedAt: null,
    }
    return createJoinOf({ meetings, readersOf: deps.readersOf, typeOf: name => currentTypes(handle.records).get(name)?.definition }, member, { meetingId, type, row })
  }

  /** The record an approved create made, while it is there and its making was not undone. */
  function madeBy(handle: CompanyData, a: Loaded): RecordRow | undefined {
    const operationId = str(a.fields.result_operation_id)
    const op = operationId ? handle.plugins.operation(operationId) : null
    const recordId = op && op.undoneBy === null ? op.recordId : null
    return recordId ? handle.records.byIds([recordId]).find(r => r.removedAt === null) : undefined
  }

  /** The card's joining: before the press for who may give it; after, whether the meeting belongs to what was made. */
  function joinView(viewer: Member, handle: CompanyData, a: Loaded, payload: PluginApprovalPayload, plugin: ActivePlugin | null): ApprovalJoin | null {
    if (a.state === 'pending') return qualifies(viewer, a) ? joinOf(viewer, payload, plugin)?.view ?? null : null
    const made = a.state === 'approved' ? madeBy(handle, a) : undefined
    const now = made ? joinOf(viewer, payload, plugin, made) : null
    // One that belongs to something else is that meeting's own matter by now.
    return now && !now.elsewhere ? { ...now.view, viewers: null, counterpart: null, digest: null } : null
  }

  async function view(viewer: Member, a: Loaded): Promise<ApprovalView | null> {
    const handle = companyData.forCompany(viewer.companyId)
    const any = payloadOf(viewer.companyId, a.row.id)
    if (!any) return null
    if (isSkillSharePayload(any.payload)) return skillView(viewer, a, { ...any, payload: any.payload })
    if (isRecordActionPayload(any.payload)) return actionView(viewer, a, { ...any, payload: any.payload })
    if (!isPluginOperationPayload(any.payload)) return null
    const fp = { ...any, payload: any.payload }
    const { payload } = fp
    const plugin = await deps.plugin(viewer.companyId, payload.plugin.id).catch(() => null)
    const def = typeOf(handle, payload.record?.id ?? null, plugin, payload.object)
    const reader = recordReader(viewer, handle.scopes.listWithRules())
    const aboutRow = payload.record ? handle.records.byIds([payload.record.id])[0] : undefined
    const meetingId = payload.basis?.meetingId
    const meetingRow = meetingId && RECORD_ID_RE.test(meetingId) ? handle.records.byIds([meetingId])[0] : undefined
    const { first, last } = requestOrigin(handle, a.row.id)
    let create: ApprovalView['create'] = null
    if (payload.create) {
      let fields: Array<{ label: string; shown: string }> = []
      if (plugin && payload.record === null) {
        const values = externalToAcb({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, payload.object, payload.create.properties).values
        fields = Object.entries(values).filter(([k]) => k !== 'title' && k !== 'summary')
          .map(([k, v]) => ({ label: def?.fields[k]?.label ?? k, shown: shownFor(viewer.companyId)(v as PluginFieldValue, def?.fields[k]) }))
      }
      create = { title: payload.create.title, fields }
    }
    // Before approving a new record: what already looks like it (only records the viewer may read).
    let similar: ApprovalView['similar'] = null
    let requests: SimilarRequest[] | null = null
    if (payload.create && payload.record === null && a.state === 'pending') {
      const found = await operations.similarRecords(viewer, payload.plugin.id, payload.operation, { title: payload.create.title, meetingId: a.meeting ?? payload.basis?.meetingId ?? null }).catch(() => null)
      similar = found && found.ok ? found.value : null
      requests = similarRequests(viewer, a, payload)
    }
    const pending = a.state === 'pending'
    // The request's words came from the record: shown only while the viewer reads it now (review #8) — asked after the
    // awaits above; a request about a record that went private after it was made shows none of them.
    const told = deps.requestWords(viewer)(a.row.id)
    const shows = told.words
    // The OK this request's write also needs (`ok_by`; the approver's own press gives it, owner decision 2026-12-22):
    // the rules' words on the card, and the request kept out of a batch approval (approval-batches.ts `keyOf`). Read
    // with the rules as they are now, while pending and while the viewer reads the record; a rule written otherwise
    // after the request was made makes the press stale (`rulesStillAsked`), so the card never shows an OK the press won't be.
    const okRules = pending && def?.rules && shows ? okRulesOf(handle, def, plugin, payload) : null
    const okSays = okRules?.says ?? []
    return {
      ...(!shows && payload.record ? hiddenMark(handle, payload.record.id) : {}),
      ...(okSays.length > 0 ? { okRequest: { says: okSays }, glance: { reasons: okSays, rulesChanged: false, steady: [], fold: false } } : {}),
      id: a.row.id, state: a.state, recordVersion: a.version, pluginId: payload.plugin.id, operation: payload.operation,
      operationLabel: plugin?.manifest.operations[payload.operation]?.label ?? payload.operation,
      systemLabel: plugin?.manifest.label ?? payload.plugin.id,
      recordId: aboutRow && reader.record(aboutRow) ? aboutRow.id : null,
      recordTitle: aboutRow && reader.record(aboutRow) ? aboutRow.title : null,
      // A field the rule looks at is marked as the rule's, so an app that folds by marks (before `fold`) shows it on top.
      changes: shows
        ? fieldViews(payload, def, shownFor(viewer.companyId)).map(c => (okSays.length > 0 && okRules?.fields.has(c.field) ? { ...c, mark: 'rule' as const } : c)) : [],
      create: shows ? create : null, similar, similarRequests: requests, join: joinView(viewer, handle, a, payload, plugin),
      basis: {
        meetingId: meetingRow && told.meeting ? meetingRow.id : null,
        meetingTitle: meetingRow && told.meeting ? meetingRow.title : null,
        quote: told.quote ? payload.basis?.quote ?? null : null,
      },
      precedents: precedents(viewer, handle, a, payload, def),
      materials: materials(viewer, handle, a, payload),
      proposedReason: told.reason ? str(a.fields.reason) : null,
      ...(basisLeftOut(payload, told) || reasonLeftOut(a, payload, told) ? { reasonHidden: true as const } : {}),
      requestedBy: a.requestedBy, requestedByAi: first?.actorKind === 'ai',
      approver: str(a.fields.assignee), ...ruleView(viewer.companyId, a),
      hash: fp.hash, version: fp.version, createdAt: a.row.createdAt,
      viewerMayApprove: pending && qualifies(viewer, a), viewerIsRequester: a.requestedBy === viewer.userId,
      outcome: pending || !last || last.version === 1 ? null : {
        at: last.at, by: last.actorId, onBehalfOf: last.onBehalfOf ?? null, note: decidersNote(last.note, a, told.reason), resultOperationId: str(a.fields.result_operation_id),
      },
    }
  }

  /** An OK request's card: the action's values before → after (while the viewer reads the record), and each rule's words. */
  function actionView(viewer: Member, a: Loaded, fp: { payload: RecordActionApprovalPayload; hash: string; version: number }): ApprovalView {
    const handle = companyData.forCompany(viewer.companyId)
    const { payload } = fp
    const def = currentTypes(handle.records).get(payload.record.type)?.definition ?? null
    const aboutRow = handle.records.byIds([payload.record.id])[0]
    const reads = readsNow(viewer, handle, payload.record.id)
    const { first, last } = requestOrigin(handle, a.row.id)
    const pending = a.state === 'pending'
    // Only of files this viewer sees: one they may not read is not there for them, this sentence included.
    const filesNotKept = pending && reads && deps.linkedFiles.notKept(viewer, payload.record.id, payload.files) ? [OK_REQUEST_FILES_NOT_KEPT] : []
    // The rules whose OK is asked, as written when it was asked: one written otherwise since is not told (its words may
    // no longer be why), and the card says so.
    const asked = payload.rules.map(r => ({ r, rule: def?.rules?.[r.rule] }))
    const current = asked.flatMap(({ r, rule }) => (rule && def && ruleHash(def, r.rule) === r.hash ? [rule] : []))
    const glance = reads ? approvalGlance({
      changed: payload.changes.map(c => c.field),
      rules: current.map(rule => ({ say: rule.say, fields: [...rule.when, ...rule.need].map(c => c.field) })),
      money: field => def?.fields[field]?.money === true,
    }) : null
    const byField = new Map(payload.changes.map(c => [c.field, c]))
    const changes: ApprovalFieldView[] = glance ? glance.order.map(field => ({ ...actionChange(def, byField.get(field)!, shownFor(viewer.companyId)), mark: glance.marks.get(field) ?? null })) : []
    const values = glance && pending && glance.steady.length > 0 ? recordValues(handle, payload.record.id) : {}
    return {
      ...(reads ? {} : hiddenMark(handle, payload.record.id)),
      id: a.row.id, state: a.state, recordVersion: a.version, pluginId: payload.plugin.id, operation: payload.action,
      operationLabel: def?.actions[payload.action]?.label ?? a.row.title,
      systemLabel: deps.pluginLabel?.(viewer.companyId, payload.plugin.id) ?? 'ACB',
      recordId: reads && aboutRow ? aboutRow.id : null, recordTitle: reads && aboutRow ? aboutRow.title : null,
      changes, create: null, similar: null, similarRequests: null,
      basis: { meetingId: null, meetingTitle: null, quote: null },
      precedents: { total: 0, items: [] },
      materials: reads && aboutRow ? [{ kind: 'record', recordId: aboutRow.id, title: aboutRow.title, version: payload.record.version }] : [],
      proposedReason: reads ? str(a.fields.reason) : null,
      requestedBy: a.requestedBy, requestedByAi: first?.actorKind === 'ai',
      approver: str(a.fields.assignee), ...ruleView(viewer.companyId, a),
      hash: fp.hash, version: fp.version, createdAt: a.row.createdAt,
      viewerMayApprove: pending && qualifies(viewer, a), viewerIsRequester: a.requestedBy === viewer.userId,
      outcome: pending || !last || last.version === 1 ? null : { at: last.at, by: last.actorId, onBehalfOf: last.onBehalfOf ?? null, note: decidersNote(last.note, a, reads), resultOperationId: null },
      // The rules' own words only while the viewer reads the record (they speak of its values), and only of the rules as
      // written when the OK was asked.
      okRequest: { says: glance?.reasons ?? [] },
      glance: glance ? {
        // `reasons` is what every app that may give an OK shows on top (OK_REASONS_APP_VERSION), so the sentence goes there.
        reasons: [...glance.reasons, ...filesNotKept], rulesChanged: current.length < asked.length,
        steady: pending ? glance.steady.map(field => ({ field, label: def?.fields[field]?.label ?? field, shown: steadyShown(values[field] ?? null, def?.fields[field]) })) : [],
      } : { reasons: [], rulesChanged: false, steady: [] },
    }
  }

  /**
   * A value a rule speaks of, as the card shows it unchanged: a kind a rule can compare (number, choice, date, …) as
   * shown; another (a person, a record, tags — a rule only asks that it is filled) only whether it is, never its id.
   */
  function steadyShown(v: LedgerValue, f: FieldDef | undefined): string {
    if (f && STEADY_SHOWN_KINDS.includes(f.kind)) return shownValue(v as PluginFieldValue, f)
    return v === null || v === '' || (Array.isArray(v) && v.length === 0) ? '（空）' : '入っています'
  }

  /**
   * Each `ok_by` rule a plugin request's write needs, by the rules now: their words (each once, in the type's order) and
   * the fields they look at (`when`). Judged on the values asked; the send also judges the values read back from outside,
   * so a mapping that changes a value may need an OK the card does not name (the send still refuses without it).
   */
  function okRulesOf(handle: CompanyData, def: TypeDefinition, plugin: ActivePlugin | null, payload: PluginApprovalPayload): { says: string[]; fields: Set<string> } {
    const rules = okNeededFor(handle, def, plugin, payload).map(o => def.rules?.[o.rule]).filter(r => r !== undefined)
    return { says: [...new Set(rules.map(r => r.say))], fields: new Set(rules.flatMap(r => r.when.map(w => w.field))) }
  }

  /**
   * The `ok_by` rules a plugin request's write needs by the type now, judged as the send judges it (`writeViews`): the
   * record's values now with the asked ones over them, and with what the outside then holds read back over them (two
   * fields can come from one property). Without the plugin, the asked values only.
   */
  function okNeededFor(handle: CompanyData, def: TypeDefinition, plugin: ActivePlugin | null, payload: PluginApprovalPayload): Array<{ rule: string; by: string }> {
    const pkg = plugin ? { manifest: plugin.manifest, types: plugin.types } : null
    let before: Record<string, LedgerValue> | null = null
    let views: Array<Record<string, LedgerValue>>
    if (payload.record) {
      before = recordValues(handle, payload.record.id)
      const asked = Object.fromEntries(payload.changes.map(c => [c.field, c.after])) as Record<string, LedgerValue>
      const written = Object.fromEntries(payload.changes.map(c => [c.property, c.rawAfter]))
      views = (pkg ? writeViews(pkg, plugin!.mapping, payload.object, asked, written) : [asked]).map(v => ({ ...before, ...v }) as Record<string, LedgerValue>)
    } else if (payload.create && pkg) {
      views = [createdValues(plugin, payload)]
    } else {
      return []
    }
    const out = new Map<string, { rule: string; by: string }>()
    for (const v of views) for (const o of okNeededBy(def, before, v)) out.set(o.rule, o)
    return [...out.values()]
  }

  /** What a create puts in the record it makes, in ACB's words (none for a change, or without the plugin). */
  const createdValues = (plugin: ActivePlugin | null, p: PluginApprovalPayload): Record<string, LedgerValue> => (plugin && p.create
    ? externalToAcb({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, p.object, p.create.properties).values as Record<string, LedgerValue> : {})

  /** What a plugin request records as its rules (`PluginApprovalPayload.rules`): each needed rule with the rule as written. */
  function rulesAsked(handle: CompanyData, def: TypeDefinition, plugin: ActivePlugin | null, payload: PluginApprovalPayload): NonNullable<PluginApprovalPayload['rules']> {
    return okNeededFor(handle, def, plugin, payload).map(o => ({ rule: o.rule, by: o.by, hash: ruleHash(def, o.rule) }))
      .sort(byRule)
  }

  /**
   * A plugin request's recorded rules are still the ones its write needs (synchronous, asked at the press and right before
   * the send): the same rules, each said by the same one and written the same. A request without recorded rules (made
   * before they were recorded) goes as before only while its write needs no OK now: an OK its card never named is never
   * given by the press.
   */
  function rulesStillAsked(companyId: string, plugin: ActivePlugin | null, payload: PluginApprovalPayload): boolean {
    const handle = companyData.forCompany(companyId)
    const def = typeOf(handle, payload.record?.id ?? null, plugin, payload.object)
    if (!payload.rules) return !def || okNeededFor(handle, def, plugin, payload).length === 0
    return !!def && canonicalJson(rulesAsked(handle, def, plugin, payload)) === canonicalJson([...payload.rules].sort(byRule))
  }

  /** A record's server values now (its state row), or none when it cannot be read. */
  function recordValues(handle: CompanyData, recordId: string): Record<string, LedgerValue> {
    const s = handle.records.states([recordId])[0]
    try { return s ? JSON.parse(s.fields) as Record<string, LedgerValue> : {} } catch { return {} }
  }

  /**
   * One change of an action as the viewer reads it: a field by its label and shown value; the state by its label; a link
   * only as changing (never what or how many); the title as 題名. A link's `before` / `after` carry what is shown, never an id.
   */
  function actionChange(def: TypeDefinition | null, c: { field: string; before: LedgerValue; after: LedgerValue }, shown: ReturnType<typeof shownFor>): ApprovalFieldView {
    const base = (label: string, beforeShown: string, afterShown: string): ApprovalFieldView =>
      ({ field: c.field, label, before: beforeShown, after: afterShown, beforeShown, afterShown, changePercent: null })
    if (isStateChange(c.field)) {
      // The type's own word for the state, else STATE_UNNAMED (the app has the core's words): never the machine name shown.
      const state = (v: LedgerValue) => (typeof v !== 'string' || v === '' ? '（なし）' : def?.stateLabels && Object.prototype.hasOwnProperty.call(def.stateLabels, v) ? def.stateLabels[v] : STATE_UNNAMED)
      const raw = (v: LedgerValue) => (typeof v === 'string' ? v : null)
      return { ...base('状態', state(c.before), state(c.after)), before: raw(c.before), after: raw(c.after) }
    }
    if (isLinkChange(c.field)) {
      // That it changes, never what or how many: a record or file the viewer cannot read must not show, not even as a count.
      return base(def?.links[c.field.slice('links.'.length)]?.label ?? 'つながり', '—', '変わります')
    }
    if (c.field === RECORD_TITLE_CHANGE) return base('題名', shownValue(c.before as PluginFieldValue), shownValue(c.after as PluginFieldValue))
    const f = def?.fields[c.field]
    const [before, after] = [c.before as PluginFieldValue, c.after as PluginFieldValue]
    return { field: c.field, label: f?.label ?? c.field, before, after, beforeShown: shown(before, f), afterShown: shown(after, f), changePercent: changePercent(before, after), diffShown: moneyDiffShown(before, after, f) }
  }

  /**
   * Where a Skill asked to be shared stands after approving (approvals.md "Skills asked to be shared"): `placed` — the
   * approver's app said it placed it (the ledger's `skill_placed`); `superseded` — a newer request for the same place
   * and name was approved, so this one is never placed again (an older content must not replace a newer one).
   */
  function skillShareStatus(companyId: string, a: Loaded, p: SkillShareApprovalPayload): { placed: boolean; superseded: boolean } {
    const handle = companyData.forCompany(companyId)
    const placed = handle.records.newestEntries([a.row.id], [SKILL_PLACED_ACTION]).length > 0
    const newer = (r: RecordRow) => r.createdAt > a.row.createdAt || (r.createdAt === a.row.createdAt && r.id > a.row.id)
    // Looked up by where it lands (`skill_destination`), every page: never cut by a company-wide cap.
    const filter = { types: [TYPE], states: ['approved'], fields: [{ name: 'operation', values: [SKILL_SHARE_OPERATION] }, { name: 'skill_destination', values: [skillShareDestination(p)] }] }
    let superseded = false
    for (let after: string | null = null; !superseded;) {
      const page = handle.records.candidatePage(filter, after, DESTINATION_PAGE)
      superseded = handle.records.byIds(page.map(r => r.id).filter(id => id !== a.row.id)).some(r => {
        if (r.removedAt !== null || !newer(r)) return false
        const other = payloadOf(companyId, r.id)?.payload
        return isSkillSharePayload(other) && other.place === p.place && other.name === p.name
      })
      if (page.length < DESTINATION_PAGE) break
      after = page[page.length - 1].id
    }
    return { placed, superseded }
  }

  /** 「管理する人に頼む」's card: the Skill's place, name and every file in full, as fixed — no plugin, record or field. */
  function skillView(viewer: Member, a: Loaded, fp: { payload: SkillShareApprovalPayload; hash: string; version: number }): ApprovalView {
    const handle = companyData.forCompany(viewer.companyId)
    const { first, last } = requestOrigin(handle, a.row.id)
    const pending = a.state === 'pending'
    const status = a.state === 'approved' ? skillShareStatus(viewer.companyId, a, fp.payload) : { placed: false, superseded: false }
    return {
      id: a.row.id, state: a.state, recordVersion: a.version, pluginId: '', operation: SKILL_SHARE_OPERATION,
      operationLabel: a.row.title, systemLabel: '', recordId: null, recordTitle: null,
      changes: [], create: null, similar: null, similarRequests: null,
      basis: { meetingId: null, meetingTitle: null, quote: null }, precedents: { total: 0, items: [] }, materials: [],
      proposedReason: str(a.fields.reason), requestedBy: a.requestedBy, requestedByAi: first?.actorKind === 'ai',
      approver: str(a.fields.assignee), ...ruleView(viewer.companyId, a),
      hash: fp.hash, version: fp.version, createdAt: a.row.createdAt,
      viewerMayApprove: pending && qualifies(viewer, a), viewerIsRequester: a.requestedBy === viewer.userId,
      outcome: pending || !last || last.version === 1 ? null : {
        at: last.at, by: last.actorId, onBehalfOf: last.onBehalfOf ?? null, note: last.note || null, resultOperationId: null,
      },
      skill: {
        place: fp.payload.place, name: fp.payload.name, version: fp.payload.version,
        // Only text is ever fixed (`skillShareShowProblem` at asking); a file that would not decode shows as empty.
        files: fp.payload.files.map(f => ({ path: f.path, size: f.size, text: skillShareText(Buffer.from(f.base64, 'base64')) ?? '' })),
        ...status,
        viewerMayPlace: a.state === 'approved' && !status.placed && !status.superseded && qualifies(viewer, a),
      },
    }
  }

  /** The rule as the card shows it: a role by its declared label. */
  function ruleView(companyId: string, a: Pick<Loaded, 'rule' | 'pluginId'>): Pick<ApprovalView, 'approverRule' | 'approverRole' | 'approverRuleLabel'> {
    const role = roleOfSpec(a.rule)
    if (role === null) return { approverRule: a.rule as Exclude<ApproverSpec, `role:${string}`>, approverRole: null, approverRuleLabel: APPROVER_LABELS[a.rule as Exclude<ApproverSpec, `role:${string}`>] }
    return { approverRule: 'role', approverRole: role, approverRuleLabel: access.roles()?.label(companyId, a.pluginId, role) ?? '役割' }
  }

  /**
   * Whom to ask (a member id), by the server's data; null when nobody fits. A
   * role (plan C3): its first holder for this まとまり who can read the place,
   * else an owner / admin (who always qualifies). `askers`: those whose OK this request does not take (`other:`), passed
   * over at every step; null (nobody can tell who they are): nobody fits.
   */
  function resolveApprover(member: Member, rule: ApproverSpec, place: RecordAccessRow,
    work: { pluginId: string; bundle: string | null }, askers: ReadonlySet<string> | null = new Set()): string | null {
    if (askers === null) return null
    const handle = companyData.forCompany(member.companyId)
    if (rule === 'self' && !askers.has(member.userId)) return member.userId
    const reads = (userId: string) => !askers.has(userId) && canReadPlace(member.companyId, handle, userId, place)
    const role = roleOfSpec(rule)
    const roles = access.roles()
    if (role !== null && roles !== null) {
      const first = [...roles.holders(member.companyId, work.pluginId, role, work.bundle)].sort().find(reads)
      if (first) return first
    }
    // A `self` request the asker may not say OK to themselves goes to who else `self` lets approve (`mayApprove`).
    if (rule === 'dept_manager' || rule === 'self') {
      const dept = departmentOf(handle, place.folder)
      const managers = dept ? [...handle.scopes.departmentManagerIds(dept.id)].sort() : []
      const first = managers.find(reads)
      if (first) return first
    }
    return [...deps.admins(member.companyId)].sort().find(reads) ?? null
  }

  /** Nobody but its askers could say this OK (`other:`): what to do, by the name the company knows the approver by. */
  function nobodyElse(member: Member, rule: ApproverSpec, pluginId: string): string {
    const role = roleOfSpec(rule)
    const label = role !== null ? access.roles()?.label(member.companyId, pluginId, role) ?? '承認する人' : APPROVER_LABELS[rule === 'self' ? 'admin' : rule as Exclude<ApproverSpec, `role:${string}`>]
    return nobodyElseText(label)
  }

  /** The refusal of an OK on one's own (`other:`), naming who may give it instead. */
  function ownOk(companyId: string, a: Loaded): Refusal {
    return refuse('forbidden', ownOkText(waitingFor(companyId, a).flatMap(id => deps.memberName?.(companyId, id) ?? [])), { code: 'NOT_APPROVER' })
  }

  /**
   * Who may approve a pending request now by its rule: the person asked and a role's holders (for its まとまり) — each
   * still a member who reads the request's place and qualifies (the same place check and `standing` as approving), the
   * requester only when the rule is `self`.
   */
  function waitingFor(companyId: string, a: Loaded): string[] {
    const handle = companyData.forCompany(companyId)
    const role = roleOfSpec(a.rule)
    const assignee = str(a.fields.assignee)
    // The person asked always (with a role nobody reading the place holds, an owner / admin is asked instead).
    const asked = [...(role !== null ? access.roles()?.holders(companyId, a.pluginId, role, a.bundle) ?? [] : []), ...(assignee ? [assignee] : [])]
    return [...new Set(asked)].filter(userId => {
      if (userId === a.requestedBy && a.rule !== 'self') return false
      const m = memberAsNow(companyId, userId)
      return m !== null && canReadPlace(companyId, handle, userId, a.row) && standing(m, a).ok
    }).sort()
  }

  function writeFailure(r: ServiceWriteFailed): Refusal {
    if (r.reason === 'assignee-cannot-read') return refuse('bad-request', APPROVER_CANNOT_READ.error, { code: APPROVER_CANNOT_READ.code })
    if (r.reason === 'stale') return refuse('conflict', 'ほかの人が先に変えました。もう一度開いてください', { code: 'VERSION_CONFLICT' })
    if (r.reason === 'records-off') return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
    return refuse('conflict', '承認のお願いを記録できませんでした', { code: 'APPROVAL_NOT_RECORDED' })
  }

  /** A Skill asked to be shared, in one line of the list. */
  function skillPlaceWords(p: SkillShareApprovalPayload): string {
    return `${p.place ?? '全社'}に「${p.name}」`
  }

  /** The request's title: what changes, never a customer's or person's name (「金額の変更」「取引を作る」). */
  function titleOf(payload: PluginApprovalPayload, def: TypeDefinition | null, operationLabel: string): string {
    if (payload.changes.length > 0) return `${payload.changes.map(c => def?.fields[c.field]?.label ?? c.field).join('・')}の変更`.slice(0, 200)
    return operationLabel.slice(0, 200)
  }

  /**
   * Record a request whose content is fixed (`canonical`), or answer with the same one still pending: the one place a
   * request is written. In one transaction: the requester asked again (`gone`, the AI's token), the approver chosen
   * again for the people as they are now, the caller's own hold, then an identical pending request of the same person
   * (or one `shared` on the same source) instead of a new one (approvals.md "Making a request").
   */
  async function fileRequest(member: Member, actor: ActorInput, r: {
    canonical: string; rule: ApproverSpec; place: RecordAccessRow; audienceNow: () => RecordAudience | null
    work: { pluginId: string; bundle: string | null }; opName: string; title: string; proposed: string | null
    /** Some rule's OK is never the asker's own (`other:`): what is asked, and the absent member the asker stands in for. */
    notAskers: { payload: ApprovalPayload; onBehalfOf: string | null } | null
    links: Record<string, string[]>; gone: () => boolean; shared: ((except: readonly string[]) => { recordId: string; by: string } | null) | null; unasked?: (approver: string) => Refusal | null
  }, held?: HeldInWrite<Refusal>): Promise<Outcome<ApprovalRequested>> {
    const handle = companyData.forCompany(member.companyId)
    const hashNow = fixedHash(r.canonical)
    // Whose OK it does not take (`other:` on one of its rules), as the people and the record's history are now.
    const askersNow = () => (r.notAskers ? askersOfPayload(handle.records, r.notAskers.payload, [member.userId, r.notAskers.onBehalfOf]) : undefined)
    const approver = resolveApprover(member, r.rule, r.place, r.work, askersNow())
    if (!approver) return refuse('conflict', r.notAskers ? nobodyElse(member, r.rule, r.work.pluginId) : '承認できる人が見つかりません。管理者に相談してください。', { code: 'NO_APPROVER' })
    const id = newRecordId(TYPE, deps.ids.newToken().slice(0, 16))
    let failure: Refusal | null = null
    // What answers instead of a new request: decided in the same transaction as the insert, so two
    // requests at the same moment cannot both pass the check (approvals.md "Making a request").
    let existing: { id: string; by: string } | null = null
    try {
      deps.transactions.run(() => {
        // Awaited since the request was prepared: the requester asked again now — the AI's token (`actorGone`), then
        // the caller's own precheck (`gone`) — and the approver chosen again for the people as they are now.
        if (actorGone(actor)) { failure = credentialGone(); throw new Error('requester-gone') }
        if (r.gone()) { failure = refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code }); throw new Error('requester-gone') }
        if (resolveApprover(member, r.rule, r.place, r.work, askersNow()) !== approver) {
          failure = refuse('conflict', '承認できる人が見つかりません。管理者に相談してください。', { code: 'NO_APPROVER' })
          throw new Error('approver-changed')
        }
        failure = held?.check() ?? null
        if (failure) throw new Error('refused-by-caller')
        const replaced = actor.kind === 'ai' ? corrections.replacing(member.companyId, actor.runId, r.opName) : []
        if (!Array.isArray(replaced)) { failure = replaced; throw new Error('too-late-to-correct') }
        // The same content asked by the same person and still pending: that request is the answer
        // (what the caller holds is kept with it).
        const same = handle.records.candidates({
          types: [TYPE], states: ['pending'],
          fields: [{ name: 'payload_hash', values: [hashNow] }, { name: 'requested_by', values: [member.userId] }],
        }, 5)[0]
        if (same && load(member, same.id)) { held?.keep(same.id); existing = { id: same.id, by: member.userId }; return }
        const shared = r.shared?.(replaced.map(x => x.id))
        if (shared) {
          // Held for this content only.
          if (payloadOf(member.companyId, shared.recordId)?.hash === hashNow) held?.keep(shared.recordId)
          existing = { id: shared.recordId, by: shared.by }; return
        }
        failure = r.unasked?.(approver) ?? null
        if (failure) throw new Error('unasked')
        // The core types are stored by every index run; a company whose map was never indexed gets them here.
        ensureCoreTypes(handle.records, deps.clock.now())
        const fixedNow = fixed.fix(member.companyId, 'approval', id, r.canonical)
        if (!fixedNow) throw new Error('fixed-content-exists')
        const made = writer.create(member.companyId, {
          type: TYPE, id, title: r.title, ...standsAt(member, actor, r.place, approver),
          // Read again in this transaction (the plugin was awaited since): the audience as it is now.
          audience: r.audienceNow(),
          fields: {
            requested_by: member.userId, assignee: approver, next_actor: approver, operation: r.opName,
            ...storedApprover(r.rule, !!r.notAskers),
            payload_hash: fixedNow.hash, payload_version: fixedNow.version, reason: r.proposed,
          },
          links: r.links,
          actor: { id: member.userId, kind: actor.kind, source: actor.source ?? null, conversationId: actor.conversationId ?? null, proposedBy: actor.proposedBy ?? null, runId: actor.runId ?? null, via: actor.via ?? null, onBehalfOf: r.notAskers?.onBehalfOf ?? null },
          note: '承認をお願いしました',
        })
        if (!made.ok) { failure = writeFailure(made); throw new Error('not-created') }
        // The set's request it takes the place of is withdrawn in this same write: never two to press for one thing. Its
        // approver is told by the new one.
        for (const old of replaced) {
          // Asked again here, on the request as it is: `replacing` named only the person's own.
          const now = handle.records.byIds([old.id])[0]
          if (!now || !mayWithdraw(member.userId, parse(member.companyId, handle, now)?.fields.requested_by)) { failure = notRequester(); throw new Error('not-theirs-to-replace') }
          const next = approvalNext(old.state, 'withdraw')
          const t = next.ok ? writer.transition(member.companyId, {
            recordId: old.id, action: 'withdraw', expectedVersion: old.version, to: next.to, fields: { next_actor: null }, quiet: true,
            actor: { id: member.userId, kind: actor.kind, source: actor.source ?? null, conversationId: actor.conversationId ?? null, runId: actor.runId ?? null }, note: '直した内容で頼み直したため、前のお願いは取り下げました',
          }) : null
          if (!t?.ok) { failure = t ? writeFailure(t) : refuse('conflict', 'このお願いはもう決まっています', { code: 'NOT_PENDING' }); throw new Error('not-replaced') }
        }
        held?.keep(id)
      })
    } catch (err) {
      if (failure) return failure
      logError('approvals', 'Recording an approval request failed', err, { company: logId(member.companyId) })
      return refuse('conflict', '承認のお願いを記録できませんでした', { code: 'APPROVAL_NOT_RECORDED' })
    }
    const found = existing as { id: string; by: string } | null
    if (found) {
      const a = load(member, found.id, true)
      const v = a ? await view(member, a) : null
      if (!v) return refuse('conflict', '承認のお願いを記録できませんでした', { code: 'APPROVAL_NOT_RECORDED' })
      if (found.by === member.userId) return ok({ outcome: 'approval-requested', approval: v, existing: true })
      const name = deps.memberName?.(member.companyId, found.by) ?? null
      return ok({ outcome: 'approval-requested', approval: v, existing: true, alreadyRequestedBy: found.by, note: alreadyRequestedText(name) })
    }
    const a = load(member, id)
    const v = a ? await view(member, a) : null
    if (!v) return refuse('conflict', '承認のお願いを記録できませんでした', { code: 'APPROVAL_NOT_RECORDED' })
    return ok({ outcome: 'approval-requested', approval: v, existing: false })
  }

  const service = {
    /** 「直す」's rules (prepared-press.ts), for the other doors of a prepared set: the outgoing mail and the one press. */
    corrections,
    /** Bound once by the plugins lane (composition/plugins.ts): who holds a business role (plan C3). */
    useRoles(r: ApprovalRoleHolders): void { access.useRoles(r) },
    /** Bound once by composition: a meeting's まとまり, as a member may choose it (minutes.ts). */
    useMeetings(p: MeetingJoinPort): void { meetings = p },
    /** Bound once by composition: the plugins' steps (plugin-steps.ts). */
    useSteps(p: ApprovalSteps): void { steps = p },

    /**
     * A plugin operation through the person's or AI's route: run it; when its
     * policy needs approval (409 APPROVAL_REQUIRED), make the request instead.
     */
    async runOrRequest(member: Member, actor: ActorInput, pluginId: string, recordId: string, operation: string, body: unknown): Promise<Outcome<unknown>> {
      const r = await operations.run(member, actor, pluginId, recordId, operation, body)
      if (r.ok || r.body.code !== 'APPROVAL_REQUIRED') return r
      return service.request(member, actor, pluginId, recordId, operation, body)
    },

    /** A create of a record (create_deal): never automatic, so it becomes a request (after every check of a direct run). */
    async createOrRequest(member: Member, actor: ActorInput, pluginId: string, operation: string, body: unknown): Promise<Outcome<unknown>> {
      const r = await operations.createRecord(member, actor, pluginId, operation, body)
      if (r.ok || r.body.code !== 'APPROVAL_REQUIRED') return r
      return service.request(member, actor, pluginId, null, operation, body)
    },

    /** Make (or find the identical pending) approval request for an operation. Body as the operation's, plus `basis?: { meetingId?, quote? }`. */
    async request(member: Member, actor: ActorInput, pluginId: string, recordId: string | null, operation: string, body: unknown, held?: HeldInWrite<Refusal>): Promise<Outcome<ApprovalRequested>> {
      // The AI emergency stop stops requests made by the AI too (people's still work; design §4-5):
      // prepareApproval refuses it (ACB_STOPPED), as the AI's token does as a whole.
      const prepared = await operations.prepareApproval(member, actor, pluginId, recordId, operation, body)
      if (!prepared.ok) return prepared
      const { approver, folder, standsInFor: [onBehalfOf = null, ...alsoFor], still } = prepared.value
      const handle = companyData.forCompany(member.companyId)
      const plugin = await deps.plugin(member.companyId, pluginId).catch(() => null)
      // The `ok_by` rules its write needs, as written now: a different set at the press or the send makes it stale.
      const typeDef = typeOf(handle, prepared.value.payload.record?.id ?? null, plugin, prepared.value.payload.object)
      const asked: PluginApprovalPayload = typeDef ? { ...prepared.value.payload, rules: rulesAsked(handle, typeDef, plugin, prepared.value.payload) } : prepared.value.payload
      const askers = notAskersOk(asked) ? [...new Set([...alsoFor, ...(asked.record === null ? askersNamed(createdValues(plugin, asked)) : [])])] : []
      const payload: PluginApprovalPayload = askers.length > 0 ? { ...asked, askers } : asked
      // `other:` (no asker's own press): the one asked is one whose press those rules take. Without it, as the company's rule says.
      const rule = notAskersOk(payload) ? okApproverWith(approver, (payload.rules ?? []).map(r => r.by)) : approver
      // The basis must be a meeting record the requester may read (else it would point at what they cannot see).
      const meetingId = payload.basis.meetingId
      let linkMeeting = false
      if (meetingId !== null) {
        const m = RECORD_ID_RE.test(meetingId) ? handle.records.byIds([meetingId])[0] : undefined
        if (!m || m.type !== MEETING_TYPE || m.removedAt !== null || !recordReader(member, handle.scopes.listWithRules()).record(m)) {
          return refuse('bad-request', 'basis.meetingId: a meeting record you can read', { code: 'BAD_LINK' })
        }
        // A meeting seen by its attendees only (minutes.md): the request lives where its record does
        // (the まとまり's department, whose approver must read it) and does not link the meeting — a
        // link would make it the meeting's attendees' only, and the meeting stays unseen by the others.
        // Asking is the attendee's own act of showing that part to the department (design §2/§5).
        linkMeeting = m.members === null
      }
      // The `bundle` link holds the record only when its type is a まとまり (a 案件, a 企画…): the core
      // never names a business plugin's type, and an operation on another kind of record still works.
      const recordRow = payload.record ? handle.records.byIds([payload.record.id])[0] : undefined
      // A record with an audience (records.md "Audiences"): its request is read by that audience, so a meeting
      // placed by another rule is not linked either (the two rules cannot be combined).
      // A request for a record not made yet is read by whom that record would be.
      const audienceNow = () => (payload.record ? handle.records.byIds([payload.record.id])[0]?.audience ?? null : operations.newRecordAudience(member.companyId, pluginId))
      // The record's type's own people (`typeAudience`): only one of them is asked (the request is read by them alone).
      const place = { id: 'approval-0000000000000000', type: TYPE, scopeId: null, path: null, folder: folder ?? null, personalOwner: null, members: null, audience: audienceNow(), typeAudience: recordRow?.typeAudience ?? null }
      if (meetingId !== null && linkMeeting && place.audience && audienceOfSources(handle.records.byIds([meetingId]), recordRow ?? place) === 'refused') linkMeeting = false
      const isBundle = !!recordRow && implementsInterface(currentTypes(handle.records).get(recordRow.type)?.definition, 'bundle')
      const canonical = approvalPayloadCanonical(payload)
      const proposed = isObj(body) && typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim().slice(0, 2000) : null

      const opName = `${pluginId}.${operation}`
      const source = createSourceOf(payload)
      // The work's まとまり: the record when it is one, else the record's own `bundle` link (a role's override).
      const workBundle = recordRow ? (isBundle ? recordRow.id : handle.records.linksFrom([recordRow.id]).find(l => l.name === 'bundle')?.targetId ?? null) : null
      const def = typeDef
      return fileRequest(member, actor, {
        canonical, rule, place, audienceNow, work: { pluginId, bundle: workBundle }, opName, proposed,
        notAskers: notAskersOk(payload) ? { payload, onBehalfOf } : null,
        title: titleOf(payload, def, plugin?.manifest.operations[operation]?.label ?? operation),
        links: { ...(payload.record && isBundle ? { bundle: [payload.record.id] } : {}), ...(meetingId && linkMeeting ? { meeting: [meetingId] } : {}) },
        // The operation's own precheck (`still`: the role and the operation's `who`, the record, the installs).
        gone: () => still() !== null,
        // A create from the same source asked by anyone and still pending, that the requester may read
        // (one pending create per source): that request is the answer. One they cannot read is never
        // met nor mentioned — they get their own.
        shared: source ? except => requestsOnSource(member, opName, source, ['pending'], except)[0] ?? null : null,
        // What is never filed: what someone else would have to approve, of a step that began by itself (they would see it
        // before its person did; a 「直す」 of it too), and, by a run nobody asked for, a source already decided.
        unasked: approver => {
          const call = steps.callOf(member, actor)
          if (call.unpressed && approver !== member.userId) return refuse('conflict', NOT_THEIRS_TO_CONFIRM.error, { code: NOT_THEIRS_TO_CONFIRM.code })
          return !call.asked && source && requestsOnSource(member, opName, source, SETTLED_STATES, []).length > 0 ? refuse('conflict', SOURCE_SETTLED.error, { code: SOURCE_SETTLED.code }) : null
        },
      }, held)
    },

    /**
     * An OK asked for an action on a record of an ACB type (a type rule's `ok_by`), from the screen of the business
     * plugin owning the type (services/operations, `records.request_ok`). The action passes every check of a
     * write but the OK (the engine's `planAct`); what it would write, the record's version, the type and the rules are
     * fixed. Nothing is written to the record: approving does that, once (`approve`).
     */
    async requestAction(member: Member, actor: ActorInput, pluginId: string, recordId: string, action: string, body: unknown, held?: HeldInWrite<Refusal>): Promise<Outcome<ApprovalRequested>> {
      const actions = deps.actions
      const handle = companyData.forCompany(member.companyId)
      if (!actions || !handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      // A person on a plugin's screen only (the AI asks through its own cards; an OK is never its).
      if (actor.kind !== 'human' || !actor.via || actor.via.plugin !== pluginId) return refuse('forbidden', 'ここからは OK をお願いできません', { code: 'NOT_VIA' })
      const b = isObj(body) ? body : null
      // Only what the request can fix: nothing that waits on files or carries a statement of its own.
      if (!b || b.attachments !== undefined || b.links !== undefined || (b.decision ?? null) !== null || (b.ok ?? null) !== null) return refuse('bad-request', OK_REQUEST_PLAIN.error, { code: OK_REQUEST_PLAIN.code })
      const planned = await actions.plan(member, actor, recordId, action, body)
      if (!planned.ok) return planned
      const p = planned.value
      if (p.waits) return refuse('bad-request', OK_REQUEST_PLAIN.error, { code: OK_REQUEST_PLAIN.code })
      // The roles an `ok_by` names are the type's plugin's: asked from that plugin's screen only.
      if (deps.typeOwner?.(member.companyId, p.type) !== pluginId) return refuse('forbidden', 'ここからは OK をお願いできません', { code: 'NOT_VIA' })
      const install = handle.plugins.install(pluginId)
      if (!install || !install.enabled) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const def = currentTypes(handle.records).get(p.type)?.definition
      const row = handle.records.byIds([recordId])[0]
      if (!def || !row) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      // An owner-only or members-only record: nobody off its list may see even that a request exists, and an approver
      // is chosen from folder readers — so none is filed (records.md "Members-only records").
      if (row.personalOwner !== null || row.members !== null) return refuse('conflict', OK_REQUEST_PRIVATE.error, { code: OK_REQUEST_PRIVATE.code })
      const needed = p.okNeeded
      if (needed.length === 0) return refuse('conflict', OK_NOT_NEEDED.error, { code: OK_NOT_NEEDED.code })
      // Whatever else the write breaks is told now, as the write itself would (those are filled first; an OK never covers them).
      if (p.rest) return p.rest
      const payload: RecordActionApprovalPayload = {
        v: 1, kind: 'record_action', plugin: { id: pluginId, version: install.version, fingerprint: install.fingerprint },
        record: { id: row.id, version: p.version, type: p.type, typeVersion: p.typeVersion },
        action, args: isObj(b.args) ? b.args as Record<string, LedgerValue> : {}, note: typeof b.note === 'string' ? b.note : '',
        changes: p.changes.map(c => ({ field: c.field, before: c.before, after: c.after })),
        rules: needed.map(n => ({ rule: n.rule, by: n.by, hash: ruleHash(def, n.rule) })),
        files: await deps.linkedFiles.keep(member, row.id),
      }
      const isBundle = implementsInterface(def, 'bundle')
      const audienceNow = () => handle.records.byIds([row.id])[0]?.audience ?? null
      // The record's type's own people (`typeAudience`): only one of them is asked (the request is read by them alone).
      const place = { id: 'approval-0000000000000000', type: TYPE, scopeId: null, path: null, folder: row.folder ?? null, personalOwner: null, members: null, audience: audienceNow(), typeAudience: row.typeAudience }
      return fileRequest(member, actor, {
        canonical: approvalPayloadCanonical(payload), rule: okApprover(needed.map(n => n.by)), place, audienceNow,
        work: { pluginId, bundle: isBundle ? row.id : handle.records.linksFrom([row.id]).find(l => l.name === 'bundle')?.targetId ?? null },
        opName: `${pluginId}.${action}`, proposed: null,
        notAskers: notAskersOk(payload) ? { payload, onBehalfOf: p.onBehalfOf } : null,
        title: `${def.actions[action]?.label ?? action}の OK`.slice(0, 200),
        links: isBundle ? { bundle: [row.id] } : {},
        // Read again in the transaction: the requester still reads the record, and it is still the version asked about.
        gone: () => {
          const now = handle.records.byIds([row.id])[0]
          const v = handle.records.states([row.id])[0]?.version
          return !now || now.removedAt !== null || v !== p.version || !readsNow(member, handle, row.id)
        },
        shared: null,
      }, held)
    },

    /**
     * 「管理する人に頼む」 (approvals.md "Skills asked to be shared"): the caller (services/skill-asks.ts) has
     * checked the files and that the member may NOT share a Skill at this place. The files are fixed with
     * their bytes; the checker is that department's 管理役 (or 管理者 for the company's top). An open request
     * of the same member, place and name with other content becomes `stale` (the Skill was rewritten after
     * asking); the same content still pending is the answer (`existing`).
     */
    async requestSkillShare(member: Member, ask: { place: string | null; name: string; version: string; files: SkillShareApprovalPayload['files'] }): Promise<Outcome<{ approval: ApprovalView; existing: boolean }>> {
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const payload = skillSharePayload(ask)
      const canonical = approvalPayloadCanonical(payload)
      const hashNow = fixedHash(canonical)
      const rule = skillShareApproverRule(ask.place)
      const place = { id: 'approval-0000000000000000', type: TYPE, scopeId: null, path: null, folder: ask.place, personalOwner: null, members: null, audience: null, typeAudience: null }
      const approver = resolveApprover(member, rule, place, { pluginId: '', bundle: null })
      if (!approver) return refuse('conflict', '確かめられる人が見つかりません。管理者に相談してください。', { code: 'NO_APPROVER' })
      const id = newRecordId(TYPE, deps.ids.newToken().slice(0, 16))
      let failure: Refusal | null = null
      let existing: string | null = null
      try {
        deps.transactions.run(() => {
          const open = handle.records.candidates({
            types: [TYPE], states: ['pending', 'sent_back'],
            fields: [{ name: 'operation', values: [SKILL_SHARE_OPERATION] }, { name: 'requested_by', values: [member.userId] }],
          }, SCAN_MAX)
          for (const c of handle.records.byIds(open.map(r => r.id))) {
            const before = parse(member.companyId, handle, c)
            const fp = payloadOf(member.companyId, c.id)
            if (!before || !fp || !isSkillSharePayload(fp.payload) || fp.payload.place !== ask.place || fp.payload.name !== ask.name) continue
            if (before.state === 'pending' && fp.hash === hashNow) { existing = c.id; return }
            // Asked again (rewritten, or after 「断る」): the earlier request can no longer be approved.
            // A pending one goes stale (its approver is told); a sent-back one — the requester's turn, and stale is not a move
            // it has — is withdrawn by them asking anew, so it leaves their 決めること (its approver decided it already).
            const stale = approvalNext(before.state, 'mark_stale')
            const withdrawn = stale.ok ? null : approvalNext(before.state, 'withdraw')
            const next = stale.ok ? { action: 'mark_stale', to: stale.to } : withdrawn?.ok ? { action: 'withdraw', to: withdrawn.to } : null
            if (!next) continue
            const t = writer.transition(member.companyId, {
              recordId: c.id, action: next.action, expectedVersion: before.version, to: next.to, fields: { next_actor: null },
              actor: { id: member.userId, kind: 'human' as const, source: null },
              note: stale.ok ? 'Skill を直して頼み直したため、前のお願いは古くなりました' : '頼み直したため、前のお願いは取り下げました',
              notify: stale.ok ? [str(before.fields.assignee) ?? ''].filter(u => u && u !== member.userId) : [],
              // Nobody is told of the withdrawal (its approver decided it already; the new request tells them itself).
              ...(stale.ok ? {} : { quiet: true }),
            })
            if (!t.ok) { failure = writeFailure(t); throw new Error('not-staled') }
          }
          ensureCoreTypes(handle.records, deps.clock.now())
          const fixedNow = fixed.fix(member.companyId, 'approval', id, canonical)
          if (!fixedNow) throw new Error('fixed-content-exists')
          const made = writer.create(member.companyId, {
            type: TYPE, id, title: `Skill「${ask.name}」をみんなで使う`, folder: ask.place, audience: null,
            fields: {
              requested_by: member.userId, assignee: approver, next_actor: approver, operation: SKILL_SHARE_OPERATION,
              approver_rule: rule, approver_role: null, payload_hash: fixedNow.hash, payload_version: fixedNow.version, reason: null,
              skill_destination: skillShareDestination(ask),
            },
            links: {},
            actor: { id: member.userId, kind: 'human', source: null, conversationId: null, proposedBy: null, runId: null, via: null },
            note: '管理する人に頼みました',
          })
          if (!made.ok) { failure = writeFailure(made); throw new Error('not-created') }
        })
      } catch (err) {
        if (failure) return failure
        logError('approvals', 'Recording a Skill share request failed', err, { company: logId(member.companyId) })
        return refuse('conflict', '頼んだことを記録できませんでした', { code: 'APPROVAL_NOT_RECORDED' })
      }
      const found = existing as string | null
      const a = load(member, found ?? id)
      const v = a ? await view(member, a) : null
      if (!v) return refuse('conflict', '頼んだことを記録できませんでした', { code: 'APPROVAL_NOT_RECORDED' })
      return ok({ approval: v, existing: found !== null })
    },

    /**
     * The fixed files of a Skill asked to be shared, for whoever may approve it — while it waits, and
     * after it was approved (placing again after a failed placement). The requester and anyone else: 403.
     */
    skillFiles(member: Member, id: string): Outcome<SkillShareFiles> {
      if (!companyData.forCompany(member.companyId).records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const a = load(member, id)
      if (!a) return notFound()
      const fp = payloadOf(member.companyId, a.row.id)
      if (!fp || !isSkillSharePayload(fp.payload)) return refuse('bad-request', 'Skill のお願いではありません', { code: 'NOT_A_SKILL_SHARE' })
      if (!standing(member, a).ok) return refuse('forbidden', 'この Skill を置けるのは、確かめる人だけです', { code: 'NOT_APPROVER' })
      if (a.state !== 'pending' && a.state !== 'approved') return refuse('conflict', 'このお願いはもう決まっています', { code: 'NOT_PENDING', state: a.state })
      const p = fp.payload
      // A newer request for the same place approved: this one is neither approved nor placed (pending or not).
      const placedOrNot = placeable(member.companyId, a, p)
      if (placedOrNot) return placedOrNot
      return ok({
        approvalId: a.row.id, hash: fp.hash, state: a.state, place: p.place, name: p.name, version: p.version,
        files: p.files.map(f => ({ path: f.path, sha256: f.sha256, base64: f.base64 })),
      })
    },

    /**
     * GET …/skill-asks/:approvalId/may-place: asked by the approver's app right before it writes into the place —
     * approved, not placed, no newer request for the same place approved meanwhile (409 SKILL_ASK_PLACED /
     * SKILL_ASK_SUPERSEDED otherwise).
     */
    skillMayPlace(member: Member, id: string): Outcome<{ mayPlace: true }> {
      if (!companyData.forCompany(member.companyId).records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const a = load(member, id)
      if (!a) return notFound()
      const fp = payloadOf(member.companyId, a.row.id)
      if (!fp || !isSkillSharePayload(fp.payload)) return refuse('bad-request', 'Skill のお願いではありません', { code: 'NOT_A_SKILL_SHARE' })
      if (!standing(member, a).ok) return refuse('forbidden', 'この Skill を置けるのは、確かめる人だけです', { code: 'NOT_APPROVER' })
      if (a.state !== 'approved') return refuse('conflict', 'このお願いは承認されていません', { code: 'NOT_APPROVED', state: a.state })
      const refusal = placeable(member.companyId, a, fp.payload)
      return refusal ?? ok({ mayPlace: true as const })
    },

    /**
     * POST …/skill-asks/:approvalId/placed { hash }: the approver's app placed exactly the files of `hash` (the
     * ledger's `skill_placed`, no state change, nobody told). Once: placed already → `already`; a newer request
     * for the same place approved meanwhile → 409 SKILL_ASK_SUPERSEDED (its app must not have placed it either:
     * `skillFiles` refused it).
     */
    skillPlaced(member: Member, id: string, body: unknown): Outcome<{ approval: ApprovalView | null; already: boolean }> {
      if (!companyData.forCompany(member.companyId).records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const a = load(member, id)
      if (!a) return notFound()
      const fp = payloadOf(member.companyId, a.row.id)
      if (!fp || !isSkillSharePayload(fp.payload)) return refuse('bad-request', 'Skill のお願いではありません', { code: 'NOT_A_SKILL_SHARE' })
      const stand = standing(member, a)
      if (!stand.ok) return refuse('forbidden', 'この Skill を置けるのは、確かめる人だけです', { code: 'NOT_APPROVER' })
      if (a.state !== 'approved') return refuse('conflict', 'このお願いは承認されていません', { code: 'NOT_APPROVED', state: a.state })
      const b = isObj(body) ? body : {}
      if (!fixed.matches(member.companyId, 'approval', a.row.id, b.hash).ok) return refuse('conflict', CONTENT_CHANGED_TEXT, { code: 'CONTENT_CHANGED' })
      const status = skillShareStatus(member.companyId, a, fp.payload)
      if (status.placed) return ok({ approval: skillView(member, a, { ...fp, payload: fp.payload }), already: true })
      if (status.superseded) return refuse('conflict', SKILL_ASK_SUPERSEDED.error, { code: SKILL_ASK_SUPERSEDED.code })
      const t = writer.transition(member.companyId, {
        recordId: a.row.id, action: SKILL_PLACED_ACTION, expectedVersion: a.version, to: null, quiet: true,
        actor: { id: member.userId, kind: 'human' as const, source: null, onBehalfOf: stand.onBehalfOf }, note: 'Skill を置きました',
      })
      if (!t.ok) return writeFailure(t)
      const again = load(member, a.row.id)
      return ok({ approval: again ? skillView(member, again, { ...fp, payload: fp.payload }) : null, already: false })
    },

    /**
     * The requests about one record — the plugin's operations, and the OKs asked from its screen for the record's own
     * actions (`requestAction`) — each only when `member` may read it (the one rule of every card: `load` with reading),
     * newest first. No await: the door answers in the same stretch as its read check.
     */
    onRecord(member: Member, pluginId: string, operations: readonly string[], recordId: string): RecordApprovalLine[] {
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return []
      const row = handle.records.byIds([recordId])[0]
      const def = row ? currentTypes(handle.records).get(row.type)?.definition : undefined
      const names = [...new Set([...operations, ...Object.keys(def?.actions ?? {})])].map(o => `${pluginId}.${o}`)
      if (names.length === 0) return []
      const version = handle.records.states([recordId])[0]?.version
      const byOperation = { types: [TYPE], fields: [{ name: 'operation', values: names }] }
      // A まとまり's requests hold it in their `bundle` link: all of them, however many others there are. Any other
      // record's are found among the newest `SCAN_MAX` of the operations' requests (no index holds the record).
      const rows = [...new Map([
        ...handle.records.candidates({ ...byOperation, link: { name: 'bundle', id: recordId } }, SCAN_MAX),
        ...handle.records.candidates(byOperation, SCAN_MAX),
      ].map(r => [r.id, r])).values()]
      // The record each is about, all in one read: only this record's are opened (each costs several reads).
      const about = handle.records.requestSources(rows.map(r => r.id))
      const lines: RecordApprovalLine[] = []
      const told = deps.requestWords(member)
      for (const r of rows) {
        if (about.get(r.id)?.record !== recordId) continue
        const a = load(member, r.id, true)
        if (!a || a.about !== recordId || a.pluginId !== pluginId) continue
        const op = (str(a.fields.operation) ?? '').slice(pluginId.length + 1)
        // An operation of the outside only while the plugin uses it, an action's OK only while the type has the action.
        const outside = operations.includes(op) ? pluginPayloadOf(member.companyId, r.id)?.payload : undefined
        const action = outside ? undefined : actionPayloadOf(member.companyId, r.id)?.payload
        if (!outside && !action) continue
        // Of an action's OK, the values given with it (what its card shows too): never the state it moves to, nor what the engine set.
        const changes = outside ? outside.changes : (action?.changes ?? []).filter(c => Object.prototype.hasOwnProperty.call(action?.args ?? {}, c.field))
        const pending = a.state === 'pending'
        const { last } = requestOrigin(handle, r.id)
        lines.push({
          id: r.id, operation: op, state: a.state, askedAt: a.row.createdAt, requestedBy: a.requestedBy,
          asked: changes.map(c => ({ field: c.field, after: c.after })),
          waitingFor: pending ? waitingFor(member.companyId, a) : [],
          ...(pending && action && (action.record.version !== version || !actionAsAsked(handle, action)) ? { outdated: true as const } : {}),
          outcome: pending || !last || last.version === 1 ? null : { by: last.actorId, at: last.at, note: decidersNote(last.note, a, told(a.row.id).reason) },
        })
      }
      lines.sort((x, y) => (x.askedAt < y.askedAt ? 1 : x.askedAt > y.askedAt ? -1 : 0))
      return lines.slice(0, RECORD_APPROVALS_MAX)
    },

    /** The member's own 「管理する人に頼む」, the newest per place and name (the Skill screen's state line). */
    mySkillAsks(member: Member): Outcome<{ asks: MySkillAsk[] }> {
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return ok({ asks: [] })
      const rows = handle.records.candidates({
        types: [TYPE], fields: [{ name: 'operation', values: [SKILL_SHARE_OPERATION] }, { name: 'requested_by', values: [member.userId] }],
      }, SCAN_MAX)
      const newest = new Map<string, MySkillAsk>()
      for (const r of rows) {
        const a = load(member, r.id)
        const fp = a ? payloadOf(member.companyId, r.id) : null
        if (!a || !fp || !isSkillSharePayload(fp.payload) || a.requestedBy !== member.userId) continue
        const key = `${fp.payload.place ?? ''}|${fp.payload.name}`
        const seen = newest.get(key)
        if (seen && seen.at >= a.row.createdAt) continue
        const reason = a.state === 'sent_back' ? requestOrigin(handle, r.id).last?.note || null : null
        newest.set(key, { approvalId: r.id, place: fp.payload.place, name: fp.payload.name, version: fp.payload.version, state: a.state, reason, at: a.row.createdAt })
      }
      return ok({ asks: [...newest.values()] })
    },

    /**
     * A request's few facts for a list (決めること's sets, `prepared-press.ts`): what `get` says of its id, state, plugin,
     * operation, hash, whether the reader may approve it and who decided it — read here only, never the card: no look for
     * similar records (that searches outside and may bring one in), nothing written. Null: what `get` would not find.
     */
    glance(member: Member, id: string): ApprovalGlance | null {
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return null
      const a = load(member, id, true)
      if (!a || !shown(a, NO_KINDS)) return null
      const any = payloadOf(member.companyId, a.row.id)
      if (!any) return null
      const p = any.payload
      const plugin = isPluginOperationPayload(p) ? { pluginId: p.plugin.id, operation: p.operation, op: str(a.fields.result_operation_id) }
        : isRecordActionPayload(p) ? { pluginId: p.plugin.id, operation: p.action, op: null }
          : null
      if (!plugin) return null
      const pending = a.state === 'pending'
      const { last } = requestOrigin(handle, a.row.id)
      return {
        id: a.row.id, state: a.state, pluginId: plugin.pluginId, operation: plugin.operation, hash: any.hash,
        viewerMayApprove: pending && qualifies(member, a), approver: str(a.fields.assignee),
        outcome: pending || !last || last.version === 1 ? null : { by: last.actorId, resultOperationId: plugin.op },
      }
    },

    /**
     * `kinds`: the cards the caller's app can show (`APPROVAL_KINDS_HEADER`); a Skill asked to be shared is, to
     * any other app, a request that does not exist (an older app would approve it without placing it).
     */
    async get(member: Member, id: string, kinds: ApprovalKinds = NO_KINDS): Promise<Outcome<{ approval: ApprovalView }>> {
      if (!companyData.forCompany(member.companyId).records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const found = load(member, id, true)
      const a = found && shown(found, kinds) ? found : null

      const v = a ? await view(member, a) : null
      return v ? ok({ approval: v }) : notFound()
    },

    /** `scope`: mine (I asked) | to-me (I may approve, or I am the one asked); `state`: pending or any. */
    async list(member: Member, query: { scope?: string; state?: string; all?: boolean }, kinds: ApprovalKinds = NO_KINDS): Promise<Outcome<{ approvals: ApprovalListItem[]; total: number }>> {
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const scope = query.scope ?? 'to-me'
      if (scope !== 'mine' && scope !== 'to-me') return refuse('bad-request', 'scope: mine | to-me')
      const state = query.state
      if (state !== undefined && state !== 'pending' && state !== 'any') return refuse('bad-request', 'state: pending | any')
      const rows = handle.records.candidates({ types: [TYPE], ...(state === 'any' ? {} : { states: ['pending'] }) }, SCAN_MAX)
      const items: ApprovalListItem[] = []
      const full = handle.records.byIds(rows.map(r => r.id))
      for (const r of full) {
        const a = load(member, r.id)
        if (!a || !shown(a, kinds)) continue
        const mineToApprove = a.state === 'pending' ? qualifies(member, a) : a.fields.assignee === member.userId
        if (scope === 'mine' ? a.requestedBy !== member.userId : !(mineToApprove || a.fields.assignee === member.userId)) continue
        const fp = pluginPayloadOf(member.companyId, a.row.id)
        const skill = fp ? null : payloadOf(member.companyId, a.row.id)?.payload
        const aboutRow = a.about ? handle.records.byIds([a.about])[0] : undefined
        const readsAbout = aboutRow ? aboutRow.removedAt === null && recordReader(member, handle.scopes.listWithRules()).record(aboutRow) : false
        // The request's words in the line only while the viewer reads its record: the card's rule (review #8).
        const words = fp && deps.requestWords(member)(a.row.id).words
          ? fp.payload.changes.map(c => `${shownValue(c.before)} → ${shownValue(c.after)}`).join('、') || (fp.payload.create?.title ?? '') : ''
        const okValues = isRecordActionPayload(skill) && readsAbout
          ? skill.changes.filter(c => c.field !== 'state' && !c.field.startsWith('links.')).map(c => `${shownValue(c.before as PluginFieldValue)} → ${shownValue(c.after as PluginFieldValue)}`).join('、') : ''
        const summary = isSkillSharePayload(skill) ? skillPlaceWords(skill) : fp ? words : okValues
        items.push({
          id: a.row.id, state: a.state, operationLabel: a.row.title, recordTitle: readsAbout && aboutRow ? aboutRow.title : null,
          summary: `${a.row.title}：${summary}`.slice(0, 300), requestedBy: a.requestedBy, approver: str(a.fields.assignee), createdAt: a.row.createdAt,
          viewerMayApprove: a.state === 'pending' && qualifies(member, a),
        })
      }
      items.sort((x, y) => (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0))
      // `all`: the batch cards read every one (approval-batches.ts; never from the route's query).
      return ok({ approvals: query.all === true ? items : items.slice(0, LIST_MAX), total: items.length })
    },

    /**
     * 「承認」: a person (session) who qualifies, with a reason and the hash they were shown. Used once.
     * `skillShare`: the 「承認して置く」 route (`POST /skill-asks/:id/approve`), the only one that approves a Skill
     * asked to be shared — the plain route refuses it (409 SKILL_ASK_NEEDS_APP), so an app that cannot place it
     * never uses the approval up; and that route approves nothing else.
     */
    async approve(member: Member, id: string, body: unknown, route: { skillShare?: boolean; batch?: (payload: PluginApprovalPayload) => boolean; showsOkReasons?: boolean } = {}): Promise<Outcome<{ approval: ApprovalView; operation?: PluginOperationRecordView }>> {
      return serialised(`${member.companyId}|${id}`, async () => {
        const a = load(member, id)
        if (!a) return notFound()
        const b = isObj(body) ? body : {}
        const stand = standing(member, a)
        if (!stand.ok) return stand.asker ? ownOk(member.companyId, a) : refuse('forbidden', 'この承認のお願いを承認できるのは、決められた人だけです', { code: 'NOT_APPROVER' })
        const correcting = () => corrections.sendRefusal(member.companyId, 'approval', a.row.id)
        const held = correcting()
        if (held) return held
        // The request's reason is kept from them (the card says so and starts with this word; an older app starts empty): they need not make one up to press.
        const withoutOne = typeof b.reason === 'string' && b.reason.trim() === '' && reasonLeftOut(a, pluginPayloadOf(member.companyId, a.row.id)?.payload, deps.requestWords(member)(a.row.id))
        const given = withoutOne ? PRESSED_REASON : b.reason
        const reasonProblem = approvalReasonProblem(given)
        if (reasonProblem) return refuse('bad-request', reasonProblem, { code: 'REASON_REQUIRED' })
        const reason = (given as string).normalize('NFC')
        const approving = approvalNext(a.state, 'approve')
        if (!approving.ok) return refuse('conflict', 'このお願いはもう決まっています', { code: 'NOT_PENDING', state: a.state })
        // The approved-content gate (approved-content.ts): the hash the approver was shown must be the newest version's,
        // and what runs is built from that version's text alone — one approval or each item of a batch (approval-batches.ts).
        const shownOk = approveShown(fixed, member.companyId, 'approval', a.row.id, b.hash)
        if (!shownOk.ok) return refuse('conflict', CONTENT_CHANGED_TEXT, { code: 'CONTENT_CHANGED' })
        let fixedPayload: ApprovalPayload
        try { fixedPayload = JSON.parse(approvedText(shownOk.approved, member.companyId)) as ApprovalPayload } catch { return refuse('conflict', CONTENT_CHANGED_TEXT, { code: 'CONTENT_CHANGED' }) }
        if (isSkillSharePayload(fixedPayload) !== (route.skillShare === true)) {
          return route.skillShare === true
            ? refuse('bad-request', 'Skill のお願いではありません', { code: 'NOT_A_SKILL_SHARE' })
            : refuse('conflict', SKILL_ASK_NEEDS_APP.error, { code: SKILL_ASK_NEEDS_APP.code })
        }
        if (isSkillSharePayload(fixedPayload)) {
          // An older content never replaces a newer one: a newer request for the same place approved → this one is not
          // (checked in the same synchronous stretch as the write, so no approval lands between them).
          if (skillShareStatus(member.companyId, a, fixedPayload).superseded) return refuse('conflict', SKILL_ASK_SUPERSEDED.error, { code: SKILL_ASK_SUPERSEDED.code })
          // Nothing runs on the server: the approver's app places exactly these files (approvals.md "Skills asked to be shared").
          const t = writer.transition(member.companyId, {
            recordId: a.row.id, action: 'approve', expectedVersion: a.version, to: approving.to, fields: { next_actor: null },
            actor: { id: member.userId, kind: 'human' as const, source: null, onBehalfOf: stand.onBehalfOf }, note: reason, decisionReason: reason, notify: [a.requestedBy],
          })
          if (!t.ok) return writeFailure(t)
          await recordDecision(member, a, reason)
          const v = await view(member, load(member, a.row.id) ?? a)
          return v ? ok({ approval: v }) : notFound()
        }
        // An OK request: the action runs once, as the one who asked (never a batch's: its card is the request alone).
        if (isRecordActionPayload(fixedPayload)) {
          if (route.batch) return refuse('conflict', CONTENT_CHANGED_TEXT, { code: 'CONTENT_CHANGED' })
          if (!route.showsOkReasons) return refuse('conflict', OK_NEEDS_APP.error, { code: OK_NEEDS_APP.code })
          return approveAction(member, a, stand.onBehalfOf, reason, fixedPayload)
        }
        if (!isPluginOperationPayload(fixedPayload)) return refuse('conflict', CONTENT_CHANGED_TEXT, { code: 'CONTENT_CHANGED' })
        const payload = fixedPayload
        const handle = companyData.forCompany(member.companyId)
        // What the approver cannot see they cannot approve (review #8 from the other side): the card shows no values of a
        // record its viewer no longer reads, so approving it would be approving blind. Sending back stays open.
        if (payload.record && !readsNow(member, handle, payload.record.id)) {
          return refuse('forbidden', TARGET_UNREADABLE.error, { code: TARGET_UNREADABLE.code })
        }
        const { first } = requestOrigin(handle, a.row.id)
        const requestedFor = {
          userId: a.requestedBy, onBehalfOf: first?.onBehalfOf ?? null, actorKind: first?.actorKind === 'ai' ? 'ai' as const : 'human' as const,
          conversationId: first?.conversationId ?? null, source: first?.actorSource ?? null,
          // The operation it starts keeps this approval's id: at most one per approval, also after a crash.
          approvalId: a.row.id,
          // The request's own reason, as the card showed it: the 経緯's note of the change (the approver's words beside it).
          reason: str(a.fields.reason),
        }
        const actor = { id: member.userId, kind: 'human' as const, source: null, onBehalfOf: stand.onBehalfOf }
        // The approver as they are now, asked after every await of the send and right before it leaves (authorization
        // review follow-up round 3): still a member, still the one who may approve it, still reading its record.
        const approverNow = (): boolean => {
          const role = deps.roleOf(member.companyId, member.userId)
          // A correction of its set that began while something was awaited: nothing leaves.
          if (role === null || correcting()) return false
          const asNow = { ...member, role }
          const again = load(asNow, a.row.id)
          if (!again || !approvalNext(again.state, 'approve').ok || !standing(asNow, again).ok) return false
          // Approved from a batch card (approval-batches.ts): still small enough under the company's setting as it is now.
          if (route.batch && !route.batch(payload)) return false
          return !payload.record || readsNow(asNow, companyData.forCompany(member.companyId), payload.record.id)
        }
        // The rules its write needs are still the ones recorded when it was asked (asked again right before the send).
        const pluginNow = await deps.plugin(member.companyId, payload.plugin.id).catch(() => null)
        // An OK is given by a press only from an app that shows its reasons on the card (0.9.0 on; the others are told to
        // update): an older card shows no reasons, so its press would give an OK the approver never read.
        if (!route.showsOkReasons) {
          const def = typeOf(handle, payload.record?.id ?? null, pluginNow, payload.object)
          if (def && okNeededFor(handle, def, pluginNow, payload).length > 0) return refuse('conflict', OK_NEEDS_APP.error, { code: OK_NEEDS_APP.code })
        }
        const rulesAsAsked = (): boolean => rulesStillAsked(member.companyId, pluginNow, payload)
        // What is joined is what the card drew: asked now (nothing sent when it moved), as the record is written and as the
        // meeting is linked. Without the digest (an older app, the phone, a set) the record is made and nothing is joined.
        const joinAsDrawn = (made?: RecordRow): CreateJoin | null => {
          const asNow = memberAsNow(member.companyId, member.userId)
          const join = asNow && typeof b.join === 'string' ? joinOf(asNow, payload, pluginNow, made) : null
          return join && join.view.digest === b.join ? join : null
        }
        if (typeof b.join === 'string' && !joinAsDrawn()) {
          const card = await view(member, load(member, a.row.id) ?? a)
          return refuse('conflict', JOIN_CHANGED_TEXT, { code: 'JOIN_CHANGED', ...(card ? { approval: card } : {}) })
        }
        const result = await operations.executeApproved(member, requestedFor, payload, reason, approverNow, stand.onBehalfOf, rulesAsAsked, () => joinAsDrawn()?.links ?? {})
        // The send awaited the outside system: the approver may have lost the target meanwhile (authorization review
        // follow-up). The approval is settled as always, but the operation — its values, the record's title — is answered
        // only while the approver reads its record now (the one read rule, the role read again).
        const shownTo = (op: PluginOperationRecordView | null): boolean => {
          const target = payload.record?.id ?? op?.recordId ?? null
          // No record (a create refused): only while the approver is still a member (Codex follow-up round 3).
          if (target === null) {
            const role = deps.roleOf(member.companyId, member.userId)
            return role !== null && load({ ...member, role }, a.row.id) !== null
          }
          return readsRecordNow(companyData.forCompany(member.companyId), member, target, deps.roleOf)
        }

        // How the send ended, as the machine moves the request from the state it was approved in (pending).
        const settle = (action: 'approve' | 'mark_stale' | 'mark_failed', fields: Record<string, LedgerValue>, note: string, decision: boolean) => {
          const next = approvalNext(a.state, action)
          if (!next.ok) return { ok: false as const, reason: 'stale' as const }
          // Stale: nothing left, so nobody pressed anything — it stays its person's alone.
          const sent = action !== 'mark_stale'
          const move = () => writer.transition(member.companyId, {
            recordId: a.row.id, action, expectedVersion: a.version, to: next.to,
            fields: { next_actor: null, ...fields }, actor, note, showIn: sent ? shownWhenPressed(handle, payload, pluginNow) : undefined, ...(decision ? { decisionReason: note } : {}), notify: [a.requestedBy],
          })
          // Sent (also when refused there): the request is shown and, with it, the record that began by itself whose run made
          // it or that it names — when that one cannot be placed it stays its person's alone, the request is shown all the same.
          return deps.transactions.run(() => {
            const moved = move()
            if (moved.ok && sent) steps.pressed(member, { runId: first?.runId ?? null, pluginId: payload.plugin.id, recordId: payload.record?.id ?? null })
            return moved
          })
        }
        // The card after the send: built for the approver as they are now (the role read again), never the role of before.
        const after = async () => {
          const role = deps.roleOf(member.companyId, member.userId)
          if (role === null) return null
          const approverNow = { ...member, role }
          const again = load(approverNow, a.row.id)
          const card = again ? await view(approverNow, again) : null
          // `view` awaited the plugin: the role read once more, the card dropped if it changed (Codex follow-up round 2).
          return card && deps.roleOf(member.companyId, member.userId) === role ? card : null
        }

        if (!result.ok) {
          const code = typeof result.body.code === 'string' ? result.body.code : ''
          const op = isObj(result.body.operation) ? result.body.operation as unknown as PluginOperationRecordView : null
          if (STALE_CODES.has(code)) {
            // The refusal's own words when it says why (the plugin's setting or the rules changed); else the shared ones.
            const staleText = code === 'APPROVAL_STALE' && typeof result.body.error === 'string' ? result.body.error : deps.outsideWords(member.companyId, payload.plugin.id).staleApproval
            const t = settle('mark_stale', {}, staleText, false)
            if (!t.ok) logError('approvals', 'Marking an approval stale failed', undefined, { company: logId(member.companyId), reason: logCode(t.reason) })
            return refuse('conflict', staleText, { code, ...(Array.isArray(result.body.notHeld) ? { notHeld: result.body.notHeld } : {}), ...(await after().then(v => (v ? { approval: v } : {}))) })
          }
          if (op) {
            // Sent and refused, or not known to have arrived: the approval is used (never retried automatically).
            const t = settle('mark_failed', { result_operation_id: op.id }, reason, false)
            if (!t.ok) logError('approvals', 'Marking an approval failed failed', undefined, { company: logId(member.companyId), reason: logCode(t.reason) })
            const card = await after()
            const body = shownTo(op) ? result.body : Object.fromEntries(Object.entries(result.body).filter(([k]) => k !== 'operation'))
            return refuse(result.kind, result.body.error as string, { ...body, ...(card ? { approval: card } : {}) })
          }
          // A stop, the plugin off, the requester's right gone…: nothing sent, the request stays pending.
          return result
        }
        const operation = result.value
        // Accepted by the outside system, also when only ACB's copy is behind: the request is approved, not failed.
        if (storedWriteOutcome('plugin-write', operation.state).state !== 'sent') {
          const t = settle('mark_failed', { result_operation_id: operation.id }, reason, false)
          if (!t.ok) logError('approvals', 'Marking an approval failed failed', undefined, { company: logId(member.companyId), reason: logCode(t.reason) })
        } else {
          const t = settle('approve', { result_operation_id: operation.id }, reason, true)
          if (!t.ok) logError('approvals', 'Marking an approval approved failed', undefined, { company: logId(member.companyId), reason: logCode(t.reason) })
          else {
            await recordDecision(member, load(member, a.row.id) ?? a, reason)
            // The record is made and stays approved whatever becomes of this: the card then says the meeting is not linked.
            const made = operation.recordId ? handle.records.byIds([operation.recordId]).find(r => r.removedAt === null) : undefined
            const asNow = memberAsNow(member.companyId, member.userId)
            if (made && asNow && joinAsDrawn(made)?.view.meeting === 'link') {
              const linked = await meetings!.link(asNow, payload.basis!.meetingId!, made.id).catch(() => null)
              if (!linked?.ok) logError('approvals', 'Linking the meeting to the made record failed', undefined, { company: logId(member.companyId), reason: logCode(String(linked?.body.code ?? 'error')) })
            }
          }
        }
        const v = await after()
        if (!v) return notFound()
        return shownTo(operation) ? ok({ approval: v, operation }) : ok({ approval: v })
      })
    },

    /** 「差し戻す」: the approver, with a reason; the request goes back to the requester's turn. */
    async sendBack(member: Member, id: string, body: unknown): Promise<Outcome<{ approval: ApprovalView }>> {
      return serialised(`${member.companyId}|${id}`, async () => {
        const a = load(member, id)
        if (!a) return notFound()
        const b = isObj(body) ? body : {}
        const stand = standing(member, a)
        if (!stand.ok) return refuse('forbidden', 'この承認のお願いを差し戻せるのは、決められた人だけです', { code: 'NOT_APPROVER' })
        // What an approver's reason may start with says nothing to who asked: a send-back is in their own words.
        const reasonProblem = approvalReasonProblem(b.reason === PRESSED_REASON ? '' : b.reason)
        if (reasonProblem) return refuse('bad-request', reasonProblem, { code: 'REASON_REQUIRED' })
        const sending = approvalNext(a.state, 'send_back')
        if (!sending.ok) return refuse('conflict', 'このお願いはもう決まっています', { code: 'NOT_PENDING', state: a.state })
        const note = (b.reason as string).normalize('NFC')
        const input = {
          recordId: a.row.id, action: 'send_back', expectedVersion: a.version, to: sending.to,
          actor: { id: member.userId, kind: 'human' as const, source: null, onBehalfOf: stand.onBehalfOf }, note, decisionReason: note, notify: [a.requestedBy],
        }
        let t = writer.transition(member.companyId, { ...input, fields: { next_actor: a.requestedBy } })
        // A requester who can no longer read it is told, but the turn is not handed to them.
        if (!t.ok && t.reason === 'assignee-cannot-read') t = writer.transition(member.companyId, { ...input, fields: { next_actor: null } })
        if (!t.ok) return writeFailure(t)
        const v = await view(member, load(member, a.row.id) ?? a)
        return v ? ok({ approval: v }) : notFound()
      })
    },

    /**
     * 「これと同じ…です（作らない）」 (plugins.md "Similar records"): a create of a
     * record is the same as an existing record. The requester (pending or sent
     * back) or whoever qualifies to approve (pending) ends the request without
     * creating anything (`withdrawn`, action `same_as_existing`; the record is
     * kept as its `bundle` link when it is a まとまり). `{ recordId, linkMeeting? }`:
     * a live record of the create's type the person may read (else 400
     * BAD_LINK, the same for one that does not exist); `linkMeeting: true` also
     * makes the request's meeting belong to it (only as `linkBundle` allows).
     */
    async sameAs(member: Member, id: string, body: unknown): Promise<Outcome<SameAsResult>> {
      const outcome = await serialised(`${member.companyId}|${id}`, async (): Promise<Outcome<{ a: Loaded; recordId: string; linkMeeting: boolean; now: Member }>> => {
        const a = load(member, id)
        if (!a) return notFound()
        const b = isObj(body) ? body : {}
        for (const k of Object.keys(b)) if (k !== 'recordId' && k !== 'linkMeeting') return refuse('bad-request', `Unknown key: ${k}`, { code: 'BAD_REQUEST' })
        if (b.linkMeeting !== undefined && typeof b.linkMeeting !== 'boolean') return refuse('bad-request', 'linkMeeting: true or false', { code: 'BAD_REQUEST' })
        const isRequester = a.requestedBy === member.userId
        const approves = a.state === 'pending' && standing(member, a).ok
        if (!isRequester && !approves) return refuse('forbidden', '「同じもの」にできるのは、お願いした人か承認する人だけです', { code: 'NOT_APPROVER' })
        // An approver reaches here only for a pending request (`approves`); the requester also for a sent-back one.
        const same = approvalNext(a.state, 'same_as_existing')
        if (!same.ok) return refuse('conflict', 'このお願いはもう決まっています', { code: 'NOT_PENDING', state: a.state })
        const fp = pluginPayloadOf(member.companyId, a.row.id)
        if (!fp || !fp.payload.create || fp.payload.record !== null) return refuse('bad-request', '新しく作るお願いではありません', { code: 'NOT_A_CREATE' })
        const handle = companyData.forCompany(member.companyId)
        const plugin = await deps.plugin(member.companyId, fp.payload.plugin.id).catch(() => null)
        // The plugin was awaited: the person's standing asked again now, as above — still a member, the request still
        // theirs to read at the same version, and still the requester or someone who approves it (`standing`).
        const role = deps.roleOf(member.companyId, member.userId)
        const now = role === null ? null : { ...member, role }
        const again = now ? load(now, id) : null
        if (!now || !again || again.version !== a.version) return notFound()
        if (!isRequester && !(again.state === 'pending' && standing(now, again).ok)) return refuse('forbidden', '「同じもの」にできるのは、お願いした人か承認する人だけです', { code: 'NOT_APPROVER' })
        const recordType = plugin?.manifest.objects[fp.payload.object]?.recordType ?? null
        const target = typeof b.recordId === 'string' && RECORD_ID_RE.test(b.recordId) ? handle.records.byIds([b.recordId])[0] : undefined
        if (!target || target.removedAt !== null || recordType === null || target.type !== recordType || !recordReader(now, handle.scopes.listWithRules()).record(target)) {
          return refuse('bad-request', 'recordId: an existing record of the same kind you can read', { code: 'BAD_LINK' })
        }
        const isBundle = implementsInterface(currentTypes(handle.records).get(target.type)?.definition, 'bundle')
        const input = {
          recordId: a.row.id, action: 'same_as_existing', expectedVersion: a.version, to: same.to, fields: { next_actor: null },
          links: isBundle ? { bundle: [target.id] } : undefined,
          actor: { id: member.userId, kind: 'human' as const, source: null }, note: SAME_AS_NOTE,
          notify: [a.requestedBy, str(a.fields.assignee) ?? ''].filter(u => u && u !== member.userId),
        }
        const t = writer.transition(member.companyId, input)
        if (!t.ok) return writeFailure(t)
        return ok({ a, recordId: target.id, linkMeeting: b.linkMeeting === true, now })
      })
      if (!outcome.ok) return outcome
      const { a, recordId, linkMeeting, now } = outcome.value
      let meeting: SameAsResult['meeting'] = 'not-asked'
      if (linkMeeting && a.meeting) {
        // The meeting is linked by the person as they were read again after the plugin's await (`now`), not before it.
        const linked = meetings ? await meetings.link(now, a.meeting, recordId) : null
        meeting = linked?.ok ? 'linked' : 'not-linked'
      }
      const v = await view(member, load(member, a.row.id) ?? a)
      return v ? ok({ approval: v, meeting }) : notFound()
    },

    /** 「取り下げる」: the requester, while pending or sent back. */
    async withdraw(member: Member, id: string): Promise<Outcome<{ approval: ApprovalView }>> {
      return serialised(`${member.companyId}|${id}`, async () => {
        const a = load(member, id)
        if (!a) return notFound()
        if (!mayWithdraw(member.userId, a.requestedBy)) return notRequester()
        const withdrawing = approvalNext(a.state, 'withdraw')
        if (!withdrawing.ok) return refuse('conflict', 'このお願いはもう決まっています', { code: 'NOT_PENDING', state: a.state })
        const t = writer.transition(member.companyId, {
          recordId: a.row.id, action: 'withdraw', expectedVersion: a.version, to: withdrawing.to, fields: { next_actor: null },
          actor: { id: member.userId, kind: 'human', source: null }, note: '取り下げました', notify: [str(a.fields.assignee) ?? ''].filter(Boolean),
        })
        if (!t.ok) return writeFailure(t)
        const v = await view(member, load(member, a.row.id) ?? a)
        return v ? ok({ approval: v }) : notFound()
      })
    },
  }

  /**
   * 「決めたこと」 for an approval (design §1-7 step 22): important, decided by
   * the approver, linked to the request and — when it is a まとまり — the record, in the department of
   * the record's folder. When the decisions service refuses (the place…), the
   * approval stands and only the refusal's code is logged.
   */
  /**
   * Approving an OK request (under the request's lock, the approver checked and the shown hash the newest): the action
   * runs once, as the one who asked, carrying the OK of exactly the rules fixed in the request. What was asked must be
   * what is there now — the record at the version asked about, the type, each rule as written, the plugin as installed —
   * else the request is stale and nothing is written. In the write's transaction (`held`): that again, the approver
   * again, then the request approved by a compare-and-set; losing it rolls the write back.
   */
  async function approveAction(member: Member, a: Loaded, onBehalfOf: string | null, reason: string, payload: RecordActionApprovalPayload): Promise<Outcome<{ approval: ApprovalView }>> {
    const actions = deps.actions
    if (!actions) return notFound()
    const handle = companyData.forCompany(member.companyId)
    if (!readsNow(member, handle, payload.record.id)) return refuse('forbidden', TARGET_UNREADABLE.error, { code: TARGET_UNREADABLE.code })
    const asAsked = (): boolean => actionAsAsked(handle, payload)
    const approverActor = { id: member.userId, kind: 'human' as const, source: null, onBehalfOf }
    const stale = async (why: string = OK_REQUEST_STALE.error): Promise<Outcome<{ approval: ApprovalView }>> => {
      const next = approvalNext(a.state, 'mark_stale')
      const t = next.ok ? writer.transition(member.companyId, {
        recordId: a.row.id, action: 'mark_stale', expectedVersion: a.version, to: next.to, fields: { next_actor: null }, actor: approverActor, note: OK_REQUEST_STALE.error, notify: [a.requestedBy],
      }) : null
      if (!t?.ok) logError('approvals', 'Marking an OK request stale failed', undefined, { company: logId(member.companyId) })
      const v = await view(member, load(member, a.row.id) ?? a)
      return refuse('conflict', why, { code: 'APPROVAL_STALE', ...(v ? { approval: v } : {}) })
    }
    if (!asAsked()) return stale()
    // The one who asked, as they are now: the engine asks again what they may do (and again in the write).
    const requester = memberNow(deps.roleOf, member.companyId, a.requestedBy)
    if (requester === null) return refuse('forbidden', 'お願いした人がこの操作をできなくなったため、実行していません', { code: 'NOT_ALLOWED' })
    // The files are still the versions the OK was asked for, looked at as the one who asked. Right before the write, whose
    // transaction cannot wait for Google or git; the action runs in it, so nothing waits between the OK and its use.
    const files = await deps.linkedFiles.compare(requester, payload.record.id, payload.files ?? [])
    if (files === 'changed') {
      const reads = recordReader(member, handle.scopes.listWithRules()).file
      return stale((payload.files ?? []).every(f => 'kind' in f || reads(f.path)) ? OK_REQUEST_FILE_CHANGED : undefined)
    }
    if (files === 'cannot-open') return refuse('conflict', OK_REQUEST_UNCHECKABLE.error, { code: OK_REQUEST_UNCHECKABLE.code })
    // A conflict, not `unavailable`: the app reads a 5xx as a lost connection and drops the sentence.
    if (files === 'unchecked') return refuse('conflict', OK_REQUEST_UNCHECKED.error, { code: OK_REQUEST_UNCHECKED.code })
    const actor: ActorInput = { kind: 'human', via: { plugin: payload.plugin.id, version: payload.plugin.version }, conversationId: null }
    const approverNow = (): boolean => {
      const now = memberNow(deps.roleOf, member.companyId, member.userId)
      if (now === null) return false
      const again = load(now, a.row.id)
      return !!again && approvalNext(again.state, 'approve').ok && standing(now, again).ok && readsNow(now, handle, payload.record.id)
    }
    let lost = false
    let kept = false
    const held: HeldInWrite<Refusal> = {
      check: () => {
        const correcting = corrections.sendRefusal(member.companyId, 'approval', a.row.id)
        if (correcting) return correcting
        if (!asAsked()) return refuse('conflict', OK_REQUEST_STALE.error, { code: 'APPROVAL_STALE' })
        if (!approverNow()) return refuse('forbidden', 'この承認のお願いを承認できるのは、決められた人だけです', { code: 'NOT_APPROVER' })
        return null
      },
      keep: () => {
        const next = approvalNext(a.state, 'approve')
        const t = next.ok ? writer.transition(member.companyId, {
          recordId: a.row.id, action: 'approve', expectedVersion: a.version, to: next.to, fields: { next_actor: null },
          actor: approverActor, note: reason, decisionReason: reason, notify: [a.requestedBy],
        }) : null
        // Someone else settled it first: the action is rolled back with it (one request, one write).
        if (!t?.ok) { lost = true; throw new Error('approval-lost') }
        kept = true
      },
    }
    let r: Outcome<unknown>
    try {
      r = await actions.act(requester, actor, payload.record.id, payload.action, { expectedVersion: payload.record.version, args: payload.args, note: payload.note }, held,
        { okGiven: new Set(payload.rules.map(x => x.rule)), changes: payload.changes })
    } catch (err) {
      if (lost) return refuse('conflict', 'このお願いはもう決まっています', { code: 'NOT_PENDING' })
      throw err
    }
    // Approved and written together (the request's mark is the write's last step): only the answer for the asker failed
    // (they no longer read it) — the approver is told it is approved.
    if (!r.ok && !kept) {
      const code = typeof r.body.code === 'string' ? r.body.code : ''
      // What was asked is no longer what is there (a write meanwhile, a rule the OK no longer covers): used up as stale.
      if (code === 'APPROVAL_STALE' || code === 'VERSION_CONFLICT' || code === RULE_NOT_MET) return stale()
      // The one who asked may no longer do it, the approver is no longer one…: nothing written, still pending.
      return r
    }
    await recordDecision(member, a, reason)
    const v = await view(member, load(member, a.row.id) ?? a)
    return v ? ok({ approval: v }) : notFound()
  }

  /**
   * Where a new request stands. Asking shows its place what a meeting's people said, which is the asker's own act: one a run
   * made is its person's alone until they press it (`shownWhenPressed`), however the run began — by itself, by a button of
   * the business's screen, by a 「直す」: they have not seen what is in it yet. One another person approves stands where they
   * read it, as before.
   */
  function standsAt(member: Member, actor: ActorInput, place: RecordAccessRow, approver: string): { personalOwner: string } | { folder: string | null } {
    return approver === member.userId && steps.callOf(member, actor).inRun ? { personalOwner: member.userId } : { folder: place.folder || null }
  }

  /** Where a request its person alone saw stands once they pressed it: where it would have been, asked by a person (`request`'s place). */
  function shownWhenPressed(handle: CompanyData, payload: PluginApprovalPayload, plugin: ActivePlugin | null): { folder: string | null } | undefined {
    if (payload.record === null) return plugin ? { folder: plugin.mapping.objects[payload.object]?.visibleToFolder ?? null } : undefined
    const row = handle.records.byIds([payload.record.id])[0]
    // About one person's own record: it has no place to stand in yet.
    return row && row.personalOwner === null ? { folder: (row.path ?? row.folder) || null } : undefined
  }

  async function recordDecision(approver: Member, a: Loaded, reason: string): Promise<void> {
    // 決めたこと turned off: the approval stands, no decision is left (and nothing is logged as a failure).
    if (deps.decisionsOn && !deps.decisionsOn(approver.companyId)) return
    const handle = companyData.forCompany(approver.companyId)
    const dept = departmentOf(handle, a.row.folder)
    if (!dept) return
    const aboutRow = a.about ? handle.records.byIds([a.about])[0] : undefined
    const isBundle = !!aboutRow && implementsInterface(currentTypes(handle.records).get(aboutRow.type)?.definition, 'bundle')
    // The decision is read by the department and searched by its words: the draft left as it was is copied there only
    // while the record is not read by fewer than the department (or the request is about none), nor is the meeting an AI
    // wrote it from. Their own words always.
    const fewerRead = (row: RecordRow | undefined) => !row || row.personalOwner !== null || row.members !== null || row.typeAudience !== null
      || row.scopeId !== null || !isSameOrAncestorPath((row.path ?? row.folder ?? '').normalize('NFC'), dept.folder.normalize('NFC'))
    const from = requestOrigin(handle, a.row.id).first?.actorKind === 'human' ? undefined : handle.records.requestSources([a.row.id]).get(a.row.id)
    const fromMeeting = !!from && (from.meeting !== null || from.quoted)
    const meetingRow = from?.meeting ? handle.records.byIds([from.meeting])[0] : undefined
    const narrower = (a.about !== null && fewerRead(aboutRow)) || (fromMeeting && (fewerRead(meetingRow) || meetingRow?.audience !== null))
    const said = narrower && isDraftReason(reason, a.fields.reason) ? DRAFT_REASON_KEPT_ON_CARD : reason
    const body = (why: string) => ({
      folder: dept.folder, title: `${a.row.title}を承認`.slice(0, 120), why, source: `承認のお願い（${a.row.id}）`.slice(0, 300),
      links: { approval: a.row.id, ...(isBundle && aboutRow ? { bundle: aboutRow.id } : {}), ...(a.meeting ? { meeting: a.meeting } : {}) },
      important: true, key: `${a.row.id}:decision`,
    })
    try {
      const r = await deps.decisions.record(approver, { kind: 'human' }, body(said.replace(/\s+/g, ' ').slice(0, 1000)))
      if (!r.ok) logError('approvals', 'The decision of an approval was not recorded', undefined, { company: logId(approver.companyId), code: logCode(String(r.body.code ?? r.kind)) })
    } catch (err) {
      logError('approvals', 'The decision of an approval was not recorded', err, { company: logId(approver.companyId) })
    }
  }

  return service
}

export type ApprovalService = ReturnType<typeof createApprovalService>
