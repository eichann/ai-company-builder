/**
 * Writes within frames (redesign step ⑤a; agent-browser.md "Writes within frames"; the contract as a checked model:
 * `model/browser-plan/FramesLife.tla`, whose server actions name the functions here). **The one owner of every state
 * move** of a frames run and its writes; the tables' CHECKs and triggers (db/schema/browser-frames.ts) are a second layer.
 *
 * The AI operates a registered domain freely; each write its page makes is held by the app (step ⑤b), matched to one of
 * the run's **frames** (a write target × at most `max` uses) and sent **once** under a permit of this service. Unlike the
 * opened lines' state table (browser-line-steps.ts, the safe pattern), the writes are not known in advance: a run holds
 * only an upper bound per frame, and a write row is appended per permit, naming the frame whose unit it took.
 *
 * - **Where the frames come from** (`start`): a company Skill's **approved** declaration, read by the server itself
 *   (`approvedFrames`: never content an app sent), or an **ad-hoc plan** the person approves on the card — checked with
 *   the declaration's own rules, never pre-approvable. A `pre_approved` Skill version needs no card unless
 *   `needsRunCard` says so (an approval no run has shown yet, or a text somebody else changed on a Skill that leaves
 *   values open, once per member: services/browser-skills.ts); then the card, and `runCardShown` with the `files` of this
 *   service's own `approvedFrames` call at approval (never from the request). A `per_run` Skill or an ad-hoc plan: the card before any
 *   permit (owner decision D1).
 * - **A permit** (one transaction): the run `open` (`waiting` → not approved; `locked` → a write was unknown, nothing more
 *   is sent in this run; `ended` → its frames are gone), **nothing in flight** (the second page write waits until the
 *   first's result is recorded), a unit of the frame left, then the gate — this PC (the run's own registration), the
 *   company's mode and the site's level, the AI stop, the person's own level (変えてよい), and for a Skill run the approval
 *   still in force for the run's declaration — a refusal of which **ends the run**. Then one unit taken (compare-and-set)
 *   and the write appended `permitted`, with both clocks' readings.
 * - **A report** names its write: `permitted` → `done` ("the site returned success"; `verified`, a safe pattern's machine
 *   check, is reserved) / `not_sent` / `unknown` (the run locks); `unknown` + `done` → `done` (late and sure; the run stays
 *   locked). A permitted write silent past permit + 5 s + 30 s on both clocks becomes `unknown` on the next touch.
 * - **What this run made** (agent-browser.md "Writes only to what this run made"): a frame whose path has `{made:<n>}`
 *   fits only an id the n-th frame's own `done` write returned in this run. The id comes with that write's `done` report
 *   (`created`), from the run's own PC like every sure report, only while the write moves `permitted` → `done` and only for
 *   a frame some frame of the run refers to; it is kept (`browser_frame_made`, the one page value the server keeps) and
 *   every permit matches against it. An `unknown`, `refused` or `not_sent` write never gives one (a late `done` after
 *   `unknown` neither: the run is locked anyway).
 * - **The end** (`end`, the run's time, leaving): the run `ended`, its unused frames gone. A write still `permitted` is left
 *   to its report or time-out (it may be on its way); leaving makes it `unknown` at once (nobody will report it).
 *
 * - **The work over** (`settle`, agent-browser.md "Letting a domain go"): a Skill run allows one work run, so an `open`
 *   Skill run whose work run is over (finished, refused, past its lease or hard end) and that has no write `permitted`
 *   ends at once (`work-ended`) and frees the domain — never a `waiting` run (its card is up), never a `locked` one (a write
 *   in doubt keeps the domain as before), never while a write may be on its way.
 *
 * - **The write ledger** (agent-browser.md "The write ledger across requests"; `model/browser-plan/LedgerLife.tla`): every
 *   permit also writes a ledger row — company × domain × outside account × the target's hash — so the once-rules reach
 *   across runs: a permit to a target whose earlier write (any run, however old) is still `permitted` / `unknown` with no
 *   answer of the person is refused (`BROWSER_WRITE_IN_DOUBT`; the run goes on for other targets), and a start names the
 *   doubts its frames may meet (`doubts`) so the app asks first. A doubt never times out: the person's answer
 *   (`confirm`) or the site's answer (a late sure report, or the app's read-back `done` with reason `read-back`) ends it.
 *
 * - **The run's promise** (agent-browser.md "The run's promise"; `promise`, `promiseAdd`): what the run may write, made once
 *   by the app before the first permit (digests of the values the person approved, the fields they bind, the stopped
 *   card's answer it continues) and added to only by the person's 「書いてよい」 on the card. Every permit of a run with a
 *   promise asks `browserPromiseVerdict` (shared/core/browser-run-promise.ts, the app asks the same): a bound field with
 *   another value or missing → `BROWSER_PROMISE_BROKEN`; a field, target or value not in it yet → `BROWSER_PROMISE_ASK`.
 *   Nothing is taken either way. A run without one (an older app) is not checked.
 * - **Sent is not done** (agent-browser.md "Sent is not done"): `refused` is the site's error, not proof that nothing was
 *   saved; only a refused write the app read again and found unchanged (`checked`) is known "not saved". Any other refused
 *   write stays in doubt for every later run (the write ledger) and may be answered about, like an unknown one.
 *
 * Time-outs are judged on every touch, never by a timer. Everything is the member's own session; another member's or
 * another company's run is the same 404 as one that does not exist.
 */
import { browserAiStopped, levelAllows, normalizeBrowserHost, type BrowserOperationSettings } from '../../shared/core/browser-operation'
import { isValidFolderName } from '../../shared/core/names'
import { BROWSER_READINESS_CONDITIONS, browserWriteReadiness, type BrowserReadinessCondition, type BrowserReadinessFacts } from '../../shared/core/browser-readiness'
import { BROWSER_RECORDING_FORMAT_TAKEN } from '../../shared/core/browser-recording'
import type { BrowserReadinessView } from '../../shared/types/browser-readiness'
import { BROWSER_PRESS_FINGERPRINT_RE, BROWSER_PRESS_HOLD_MS } from '../../shared/core/browser-press'
import { BROWSER_PLAN_TIMES, BROWSER_REPORT_REASONS } from '../../shared/core/browser-plans'
import { browserSkillDeclarationFrom, browserSkillPlaceWords, browserSkillQueryHasPlaceholder, parseBrowserSkillPath, BROWSER_SKILL_LIMITS, BROWSER_SKILL_PROBLEM_WORDS, isBrowserSkillReceipt, type BrowserSkillReceipt, type BrowserSkillWrite } from '../../shared/core/browser-skill'
import { BROWSER_DEVICE_WORDS } from '../../shared/core/browser-device'
import {
  browserAdhocWritesProblem, browserFrameMismatch, browserFramesMayMeet, browserWriteTarget, BROWSER_FRAME_REQUEST_LIMITS, type BrowserFrameRequest, type BrowserMadeIds } from '../../shared/core/browser-frame-match'
import { BROWSER_FRAME_RUN_TIMES, browserFrameApproveMs } from '../../shared/core/browser-run-budget'
import { canonicalJson } from '../../shared/core/fixed-content'
import { RECORD_ID_RE } from '../../shared/core/records'
import {
  BROWSER_PROMISE_LIMITS, browserOpenSegments, browserPathSegments, browserPromiseState, browserPromiseVerdict, readBrowserPermitCheck, readBrowserRunPromise, readBrowserRunPromiseAddition,
  type BrowserPromiseFrame, type BrowserRunPromiseAddition, type BrowserRunPromiseInput,
} from '../../shared/core/browser-run-promise'
import type {
  BrowserFrameConfirmAnswer, BrowserFrameDoubt, BrowserFramePermit, BrowserFramePressed, BrowserFramePressRegistered, BrowserFrameReportAnswer, BrowserFrameRunStart, BrowserFrameRunView, BrowserFrameWriteResult,
} from '../../shared/types/browser-frames'
import type { BrowserRunSend } from '../../shared/types/browser-runs'
import type { TokenDigest } from '../ports/key-broker'
import { BROWSER_REQUEST_MAX_PAGES } from '../../shared/core/browser-request'
import { createBrowserRequests } from './browser-requests'
import type { BrowserRequestPress, BrowserRequestPressRegistered, BrowserRequestView } from '../../shared/types/browser-requests'
import type { BrowserFrameRepository, BrowserSendRules, SentBefore, FramePressRow, FrameRow, FrameRunRow, FrameRunStep, FrameWriteRow } from '../ports/browser-frames'
import { BROWSER_TRIAL_STOPS, browserTrialStopOutcome, type BrowserDraftTrialResult, type BrowserTrialResult, type BrowserTrialStop } from '../../shared/core/browser-trial'
import type { Clock, IdGenerator, MonotonicClock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import type { Transactions } from '../ports/transactions'
import { hashCanonical } from '../lib/content-hash'
import { hasFullAccess, type Member } from './access'
import type { BrowserDeviceGate } from './browser-devices'
import type { BrowserSiteGrants } from './browser-site-grants'
import { BROWSER_SKILL_REF_MAX, type BrowserSkillApproved, type BrowserSkillService } from './browser-skills'
import { browserSkillStepsSeal, browserSkillStepsText, type BrowserSkillStepsSeal } from '../../shared/core/browser-skill-steps'
import { isBrowserSkillDraftId, type BrowserSkillDraftService } from './browser-skill-drafts'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import { logCode, logError, logId, safeLog, type SafeLog } from '../lib/error-log'

export interface BrowserFrameDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  monotonic: MonotonicClock
  ids: IdGenerator
  /** sha256 of the card's one-time approval value (only its digest is stored). */
  tokenDigest: TokenDigest
  /** The member's browser setting now (the company's mode with their own, the registered sites and their levels). */
  browserPolicy: (member: Member) => BrowserOperationSettings
  aiStops: (member: Member) => { all: boolean; tools: readonly string[] }
  /** This PC's registration (agent-browser.md "This PC's registration"). */
  devices: Pick<BrowserDeviceGate, 'check'>
  /** The person's own level on the registered site (agent-browser.md "Who may use a site"). */
  siteGrants: Pick<BrowserSiteGrants, 'allows'>
  /** 「Skill の承認」 (services/browser-skills.ts): the frames of an approved declaration, read by the server. */
  skills: Pick<BrowserSkillService, 'declaredWrites' | 'resolve' | 'readsSkill' | 'approvedFrames' | 'stillApproved' | 'approvalMode' | 'sendMarked' | 'runCardShown' | 'stepsSeal'>
  /**
   * Whether an operator run (services/browser-runs.ts, step ④) holds the domain now: step ⑤b joins the two locks, so a
   * frames run never starts while another run operates the domain. Absent: no operator runs (tests of ⑤a).
   */
  operatorRunOn?: (companyId: string, host: string) => { until: number } | null
  /** Which wait of which plugin step work with `skill` for `recordId` in the member's consultation is (plugin-steps.ts `siteWorkFor`), or null. */
  stepWorkOf?: (member: Member, conversationId: string, recordId: string, skill: string) => (Omit<FrameRunStep, 'list'> & { title: string }) | null
  /** Absent: the company has no business steps (tests of the frames alone). */
  sendRules?: BrowserSendRules
  /**
   * Whether the run's one work run (its `skill` operator run, services/browser-runs.ts `workRunOver`) was started and is
   * over — finished, refused, or past its lease or hard end. An open Skill run whose work is over and that has no write in
   * flight can be used for nothing more, so it ends at once (`work-ended`) and lets the domain go. Absent: never.
   */
  workRunOver?: (companyId: string, frameRunId: string) => boolean
  /**
   * A run of the member's own Skill draft (owner decision 2026-12-23): the draft at the version they name, read by the
   * drafts' own service (services/browser-skill-drafts.ts: whose, a member this time, within its 30 days) at the start,
   * the approval and every permit. Absent: no draft runs.
   */
  drafts?: Pick<BrowserSkillDraftService, 'forRun' | 'personSendsIn' | 'stoppedIn'>
  /** Where a report that contradicts the person's answer is noted (ids and fixed words only; default console). */
  log?: Pick<SafeLog, 'warn'>
  /** 「管理者に頼む」's people and inbox (the end of this file). Absent: no one can be asked (tests of the gate). */
  asks?: BrowserAskPeople
}

export const BROWSER_FRAME_TIMES = {
  /** A run waiting for the person's approval of its plan ends after this (shared/core/browser-run-budget.ts: the app's card waits as long). */
  approve: BROWSER_FRAME_RUN_TIMES.approve,
  /** A Skill's run (made before its preview) waits this long: its preview's budget and then the card's time (`browserFrameApproveMs`). */
  approveSkill: BROWSER_FRAME_RUN_TIMES.approveSkill,
  /** A run ends this long after it started, whatever its state (its unused frames are gone; room for a Skill run's work). */
  run: BROWSER_FRAME_RUN_TIMES.run,
  /** A permit is good for this long (the app sends only within it). */
  permit: BROWSER_PLAN_TIMES.permit,
  /** Beyond the permit, how long before a silent write becomes unknown. */
  grace: BROWSER_PLAN_TIMES.grace,
} as const

export const BROWSER_FRAME_WORDS = {
  badRequest: '頼み方の形が正しくありません',
  notFound: 'この実行は見つかりません',
  notAllowed: 'この会社では、いまこのサイトで書き込みはできません',
  aiStopped: 'AI が止められているので、ブラウザ操作はできません',
  notGranted: 'このサイトで AI に変えてもらうことは、まだ認められていません',
  busy: 'このサイトでは、ほかの実行が動いています。それが済むまで待ってください',
  notApproved: '計画がまだ承認されていません。カードで確かめてください',
  planChanged: '計画が変わりました。カードを見直してから、もう一度確かめてください',
  skillChanged: 'Skill が直されました。もう一度頼み直してください',
  afterUnknown: '前の書き込みが届いたか分からないので、この実行では、もう書き込みません',
  ended: 'この実行は終わりました。書き込むなら、もう一度頼んでください',
  inFlight: 'ひとつ前の書き込みの結果がまだ届いていません。届いてからもう一度',
  usedUp: 'この送り先には、決めた回数まで書き込みました',
  notWaiting: 'この計画は、もう承認を待っていません',
  reportConflict: '前の報告と食い違う報告です',
  writeNotFound: 'その書き込みは見つかりません',
  mismatch: 'この書き込みは、計画の送り先の枠に合いません（送りません）',
  widePlan: '計画の送り先が広すぎます。送り先は決まった言葉で始まるアドレスにしてください',
  madePlan: '「この作業で作ったものにだけ書く」指定は、承認された会社の Skill でだけ使えます',
  queryPlan: '送り先のアドレスの ? のあと（query）の指定は、承認された会社の Skill でだけ使えます',
  confirmPlan: '「ACB で人が押してから送る」指定は、承認された会社の Skill でだけ使えます',
  personPressNotYet: 'この Skill は、送る前に ACB で人が中身を見て押す形です。アプリを新しくすると使えます',
  personPressWhole: 'この手順は、送る欄を全部カードで見てから押す形です。アプリを新しくすると使えます',
  pressNotPerson: 'この送り先は、ACB で人が押して送る形ではありません',
  pressRequired: 'この書き込みは、ACB で本人が［申請する］を押してから送ります',
  fileNotDeclared: 'この書き込み先には、ファイルを送れません（手順で添付の欄に決められていません）',
  pressExpired: '押せる時間が過ぎました。もう一度確かめてください',
  pressMismatch: '確かめた内容と、送ろうとしている内容が違います。もう一度確かめてください',
  pressReplaced: 'あとから新しい確かめが出たので、この確かめは使えません',
  pressUsed: 'この確かめは、もう使いました',
  pressRefused: 'この押しは受け付けられません。カードからもう一度確かめてください',
  approvalRefused: 'この承認は受け付けられません。カードからもう一度確かめてください',
  confirmNotUnknown: 'この書き込みは、届いたか分からないものではありません',
  confirmTooEarly: 'まだ送られるかもしれないため、少し待ってから確かめてください',
  confirmDone: 'この書き込みについては、もう答えてあります',
  stepOnly: 'ここへの送信は会社の手順で行うものなので、この相談からは送れません。その仕事の画面で、手順を始めてから頼んでください',
  stepUnread: '会社の手順で使う Skill が今は読めないため、この相談からは送れません。少し待ってからもう一度頼むか、管理者に相談してください',
  sentBefore: 'この件はもう送っているか、届いたか分からないため、二重に届かないように送りません。サイトで届いているか確かめてください。届いていないときは、カードの［もう一度送る］を押してください。ボタンが出ないときは、ACB を新しくしてから、もう一度頼んでください（一覧の行には出ません）',
  resendNotNeeded: 'この件はまだ送っていないため、送り直しの確認は要りません',
  inDoubt: '前にこの送り先へ送った書き込みの結果が分からないままです。済んでいたかどうかを答えてから、もう一度頼んでください',
  promiseBroken: 'この書き込みは、この作業で約束した値と違うので送りません',
  promiseAsk: 'この書き込みには、この作業の約束にないものがあります。カードで本人に確かめてください',
  promiseRequired: 'この Skill の書き込みは、作業の約束を先に決めてからでないと許可できません。ACB を新しくしてから、もう一度頼んでください',
  promiseMade: 'この作業の約束は、もう決まっています',
  promiseLate: 'この作業の約束は、最初の書き込みの前にだけ決められます',
  promiseMissing: 'この作業には約束がありません',
  promiseFull: 'この作業の約束には、これ以上書き足せません',
  framePlanOnly: '送り先を後から足せるのは、その場で作った計画の作業だけです',
  frameThere: 'この送り先は、この作業の計画にもうあります。もう一度送る時は、新しく頼んでください',
  framesFull: 'この作業には、これ以上送り先を足せません',
  trial: '事前テストでは、書き込みを送りません',
  notTrial: 'この実行は事前テストではありません',
  trialPlan: '事前テストは、承認された会社の Skill か、自分の手順の下書きでだけできます',
  draftNoTrial: '手順の下書きに送らない試しはありません。trial を入れずに draft だけで頼むと、送る前にユーザーがカードで［任せる］を押してから動きます',
  draftPersonSends: '最後は本人が押すと決めた送信です。アプリを新しくするか、その手順の下書きで頼んでください',
  draftChanged: '手順の下書きが直されたか、消されました。今の下書きで、もう一度頼んでください',
  draftQueryOpen: '手順の下書きに、送り先のアドレスの ? のあと（query）の値が {x} や {n} のままの書き込みがあります。その値をユーザーに聞いて、下書きの browser.yaml に書いて save してから頼んでください',
  draftTrialsGone: '手順の下書きの送らない試しは、もうありません',
  draftDeclined: '管理者が、この手順を会社で使うのを見送りました。この先は送りません',
  draftRevoked: '管理者が、この手順から作った会社の Skill を使うのをやめました。この先は送りません',
} as const
const W = BROWSER_FRAME_WORDS

/**
 * The sources this build reads a run's frames from. A row naming any other ends on its first touch with `UNKNOWN_SOURCE`
 * (fail closed; design memo 「記録からSkillの下書き」 §6, Codex point 8): never read as an ad-hoc plan's, already approved.
 */
const KNOWN_SOURCES: readonly string[] = ['skill', 'adhoc']
export const UNKNOWN_SOURCE = 'unknown-source'

/** The end reason of a Skill run ended because its one work run is over (`settle`). */
export const WORK_ENDED = 'work-ended'

const RUN_ID_RE = /^bf_[0-9a-f]{32}$/
const CONVERSATION_RE = /^[A-Za-z0-9_-]{1,100}$/
const HASH_RE = /^sha256:[0-9a-f]{64}$/
const TOKEN_RE = /^[0-9a-f]{64}$/
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.[\]-]*$/
/** What a done write made, as its report names it (the app's `createdIdOf`: a plain token). */
const MADE_RE = /^[A-Za-z0-9_-]{1,64}$/

/** The permit's `request` as the app read the held write (only its shape: method, path, the frame's fixed fields). */
function requestOf(v: unknown): BrowserFrameRequest | null {
  if (!isMap(v) || Object.keys(v).length !== 3 || typeof v.method !== 'string' || typeof v.path !== 'string' || !isMap(v.fields)) return null
  if (v.method.length > 10 || v.path.length > BROWSER_FRAME_REQUEST_LIMITS.path) return null
  const entries = Object.entries(v.fields)
  if (entries.length > BROWSER_FRAME_REQUEST_LIMITS.fields) return null
  const fields: Record<string, string> = {}
  for (const [k, value] of entries) {
    if (k.length > BROWSER_FRAME_REQUEST_LIMITS.fieldName || !FIELD_NAME_RE.test(k)) return null
    if (typeof value !== 'string' || value.length > BROWSER_FRAME_REQUEST_LIMITS.fieldValue) return null
    fields[k] = value
  }
  return { method: v.method, path: v.path, fields }
}
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)
/** `forStep` of a start, exactly in its form: the record the work is for and, for one row of a list, which row of which list. */
function readForStep(v: unknown): { record: string; list: { id: string; row: number } | null } | null {
  if (!isMap(v) || !keysWithin(v, ['record', 'list']) || typeof v.record !== 'string' || !RECORD_ID_RE.test(v.record)) return null
  if (!own(v, 'list')) return { record: v.record, list: null }
  const l = v.list
  if (!isMap(l) || !keysWithin(l, ['id', 'row']) || typeof l.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(l.id) || !Number.isSafeInteger(l.row) || (l.row as number) < 0) return null
  return { record: v.record, list: { id: l.id, row: l.row as number } }
}
const keysWithin = (o: Record<string, unknown>, allowed: readonly string[]) => Object.keys(o).every(k => allowed.includes(k))
/** A permit's `application: { id, page, part }` (an application's page and the part held now), or null when malformed. */
const applicationRefOf = (v: unknown): { id: string; page: number; part: string } | null => {
  if (!isMap(v) || !keysWithin(v, ['id', 'page', 'part'])) return null
  if (typeof v.id !== 'string' || !/^br_[0-9a-f]{32}$/.test(v.id) || !Number.isSafeInteger(v.page) || (v.page as number) < 1 || (v.page as number) > BROWSER_REQUEST_MAX_PAGES) return null
  if (typeof v.part !== 'string' || !/^hmac:[0-9a-f]{64}$/.test(v.part)) return null
  return { id: v.id, page: v.page as number, part: v.part }
}

/**
 * A permit's `files: { field: 'sha256:…' }` (design 「ブラウザの添付」 12-23): 1 to the most a target declares, each the
 * sha256 of the one file the app assembled into that field — never a name or a path. Null when malformed.
 */
const filesRefOf = (v: unknown): Record<string, string> | null => {
  if (!isMap(v)) return null
  const keys = Object.keys(v)
  if (keys.length < 1 || keys.length > BROWSER_SKILL_LIMITS.files) return null
  return keys.every(k => typeof v[k] === 'string' && /^sha256:[0-9a-f]{64}$/.test(v[k] as string)) ? { ...v } as Record<string, string> : null
}
/** A permit's `press: { seq, fingerprint }`, or null when malformed. */
const pressRefOf = (v: unknown): { seq: number; fingerprint: string } | null => {
  if (!isMap(v) || !keysWithin(v, ['seq', 'fingerprint']) || !Number.isSafeInteger(v.seq) || (v.seq as number) < 1) return null
  return typeof v.fingerprint === 'string' && BROWSER_PRESS_FINGERPRINT_RE.test(v.fingerprint) ? { seq: v.seq as number, fingerprint: v.fingerprint } : null
}
const iso = (ms: number) => new Date(ms).toISOString()
const ms = (s: string) => Date.parse(s)
const RESULTS: readonly BrowserFrameWriteResult[] = ['done', 'not_sent', 'unknown', 'refused']
/**
 * A frame's promise fields as the frames table keeps them (`{ body?, bind?, show?, button? }`), or null when none were
 * declared. `show`, `button`, `money` and `files` (a `confirm: person` target's card) are kept beside them; a row written
 * before has none of them (a `confirm: person` target always declares `body`, so its row is never null).
 */
/** A draft write whose fields no recording named: it promises none of them (`body: []`, no `bind`), so each is asked. */
const fieldsAsked = (w: BrowserSkillWrite): BrowserSkillWrite => {
  const asked: BrowserSkillWrite = { ...w, body: [] }
  delete asked.bind
  return asked
}

/**
 * Null when an app that says `press` (absent: it knows no press) may run these writes: any `confirm: person` needs the
 * press (1); one declared `show: all` an app that also never shows an empty card for a write with nothing to show (2).
 */
const pressRefusal = (writes: readonly BrowserSkillWrite[], press: unknown) => {
  if (writes.some(w => w.showAll) && press !== 2) return refuse('conflict', W.personPressWhole, { code: 'BROWSER_SKILL_PERSON_PRESS_WHOLE' })
  if (writes.some(w => w.confirm === 'person') && press === undefined) return refuse('conflict', W.personPressNotYet, { code: 'BROWSER_SKILL_PERSON_PRESS_NOT_YET' })
  return null
}
/** The write as one the member presses themselves, its card showing every field it carries. */
const pressedWhole = (w: BrowserSkillWrite): BrowserSkillWrite => ({ method: w.method, path: w.path, query: w.query, max: w.max, fields: w.fields, confirm: 'person', showAll: true })
/** A frame's write as a run holds it. `anyFile`: a file may go in any field of it, with the person's press (`attach` at the start). */
type RunWrite = BrowserSkillWrite & { anyFile?: true }
/**
 * A write of a run that carries files with no company Skill (design 「ブラウザの添付」 12-30): nobody reviewed which field takes
 * a file, so every write of it goes only with the person's press, and any field may hold one. What the declaration said of
 * it (`body`, `bind`…) still holds; a plain write shows every field.
 */
const withFiles = (w: BrowserSkillWrite): RunWrite => ({ ...w, confirm: 'person', ...(w.confirm === 'person' ? {} : { showAll: true as const }), anyFile: true })
const framePromiseColumn = (w: RunWrite): string | null =>
  (w.body || w.bind || w.showAll ? canonicalJson({
    ...(w.showAll ? { showAll: true } : {}),
    ...(w.body ? { body: [...w.body] } : {}), ...(w.bind ? { bind: { ...w.bind } } : {}),
    ...(w.show ? { show: { ...w.show } } : {}), ...(w.button !== undefined ? { button: w.button } : {}), ...(w.money ? { money: [...w.money] } : {}),
    ...(w.files ? { files: { ...w.files } } : {}), ...(w.receipt ? { receipt: { ...w.receipt } } : {}), ...(w.anyFile ? { anyFile: true } : {}),
  }) : null)
/** A frame row as the promise reads it (a `confirm: person` frame's `show` too: a field it cannot explain is refused). */
const promiseFrameOf = (f: { path: string; fields: string; promise: string | null; confirm: 'person' | null }): BrowserPromiseFrame & { button?: string; money?: string[]; files?: Record<string, string>; receipt?: BrowserSkillReceipt; anyFile?: true } => {
  const p = f.promise === null ? {} : JSON.parse(f.promise) as { body?: string[]; bind?: Record<string, string>; show?: Record<string, string>; showAll?: unknown; button?: string; money?: string[]; files?: Record<string, string>; receipt?: unknown; anyFile?: unknown }
  return {
    path: f.path, fields: JSON.parse(f.fields) as Record<string, string>, ...(p.body ? { body: p.body } : {}), ...(p.bind ? { bind: p.bind } : {}),
    // The site's receipt the app hands on (a row written before has none).
    ...(isBrowserSkillReceipt(p.receipt) ? { receipt: { label: p.receipt.label, number: p.receipt.number } } : {}),
    ...(f.confirm === 'person' ? { confirm: 'person' as const, ...(p.show ? { show: p.show } : {}), ...(p.showAll === true ? { showAll: true as const } : {}), ...(typeof p.button === 'string' ? { button: p.button } : {}), ...(Array.isArray(p.money) ? { money: p.money } : {}), ...(isMap(p.files) ? { files: p.files } : {}), ...(p.anyFile === true ? { anyFile: true as const } : {}) } : {}),
  }
}
const CONFIRM_ANSWERS: readonly BrowserFrameConfirmAnswer[] = ['done', 'not_done']
/** A stop or refusal kept as a test's result code (the column's CHECK too); anything else is kept as `ended`. */
const TRIAL_CODE_RE = /^[A-Za-z0-9_-]{1,64}$/
/** At most this many results answered for one Skill. */
export const BROWSER_TRIAL_RESULTS_MAX = 20
/** The headings a `confirm: person` frame's card would show (its bound and shown fields' labels, the frame's own words: never a value). */
const trialCardOf = (f: { bind?: Readonly<Record<string, string>>; show?: Readonly<Record<string, string>> }): string[] =>
  [...new Set([...Object.values(f.bind ?? {}), ...Object.values(f.show ?? {})])]

/**
 * The outside account a member's writes go to, as the write ledger keys it (agent-browser.md "The write ledger across
 * requests"). The core knows no site's account marker, and each member's window holds their own login (one partition per
 * account × company × site), so the account is that login: the member. Kept as its own column so a site's reviewed account
 * reader can name it later without changing the table.
 */
export const ledgerAccountOf = (userId: string): string => `member:${userId}`

/** What a run made, by the frame that made it (the permit's `{made:<n>}` matches against it). */
function madeIds(rows: ReadonlyArray<{ frameIdx: number; made: string }>): BrowserMadeIds {
  const out = new Map<number, Set<string>>()
  for (const row of rows) out.set(row.frameIdx, (out.get(row.frameIdx) ?? new Set()).add(row.made))
  return out
}

interface StartFrames {
  host: string
  source: 'skill' | 'adhoc'
  skill: string | null
  declarationHash: string | null
  files: string | null
  writes: readonly RunWrite[]
  /** The run was started for files (`attach`): every write of it, a target added later too, takes one with the person's press. */
  anyFile?: true
  /** The approved declaration's addresses (a Skill run; an ad-hoc plan has none), answered by the start only. */
  afterRead: readonly string[]
  neverRead: readonly string[]
  /** The approved declaration's account marker name (a Skill run), or null. */
  accountMarker: string | null
  /** The run may open at once (a pre-approved Skill version whose text nobody changed since). */
  preApproved: boolean
  /** A Skill's steps sealed at the folder version the frames come from (answered by the start only); null for an ad-hoc plan. */
  steps: BrowserSkillStepsSeal | null
  /** A Skill's approval row the frames rest on (checked again inside the start's transaction). */
  approval: number | null
  /** The member's own draft the frames came from (a real run, never pre-approved); else null. */
  draft: { id: string; version: string } | null
}

/** A press id in a path: the run's confirmation number. */
const PRESS_SEQ_RE = /^[1-9][0-9]{0,5}$/

/** 「ブラウザ操作」's 準備の1枚 (UX check 12-23): the longest Skill name or path `readiness` reads. */
export const BROWSER_READINESS_REF_MAX = 600
const READINESS_BAD = '頼み方の形が正しくありません。'

/** The PC check's refusal as the fact (`check` with no plan: `ELSEWHERE` cannot happen; anything unknown is "not registered"). */
const readinessPcFact = (code: unknown): BrowserReadinessFacts['pc'] =>
  code === 'BROWSER_DEVICE_PENDING' ? 'pending' : code === 'BROWSER_DEVICE_REVOKED' ? 'revoked' : 'none'

/** A Skill refusal's code as the fact (`resolve`, then `approvedFrames`). */
const readinessSkillFact = (code: unknown): Exclude<BrowserReadinessFacts['skill'], null | 'ok'> =>
  code === 'BROWSER_SKILL_AMBIGUOUS' ? 'ambiguous'
    : code === 'BROWSER_SKILL_DOMAIN_NOT_REGISTERED' ? 'site-not-registered'
      : code === 'BROWSER_SKILL_BAD_DECLARATION' ? 'unreadable'
        : code === 'BROWSER_SKILL_NOT_APPROVED' ? 'not-approved'
          : 'not-found'

/** What a frames run sent, as `sendsOf` answers it; `at`: when the server permitted it. */
export interface BrowserFrameRunSends {
  skill: string | null
  approvedAt: string | null
  sends: Array<BrowserRunSend & { at: string }>
}
const SEND_OUTCOME: Readonly<Record<FrameWriteRow['state'], BrowserRunSend['outcome']>> = {
  permitted: 'sending', done: 'done', verified: 'done', not_sent: 'not-sent', unknown: 'unknown', refused: 'site-refused',
}

export function createBrowserFrameService(deps: BrowserFrameDeps) {
  const { companyData, transactions, clock, monotonic, ids, tokenDigest } = deps
  const repo = (companyId: string): BrowserFrameRepository => companyData.forCompany(companyId).browserFrames
  const bad = (): Refusal => refuse('bad-request', W.badRequest, { code: 'BROWSER_FRAME_BAD_REQUEST' })
  const missing = (): Refusal => refuse('not-found', W.notFound, { code: 'BROWSER_FRAME_RUN_NOT_FOUND' })
  // 申請の1回 (services/browser-requests.ts): its admission and page permits share this service's gate and transactions.
  const requests = createBrowserRequests({
    repo, clock, monotonic, ids, tokenDigest,
    gate: (member, host, deviceKey) => gate(member, host, deviceKey, null),
    pc: (member, deviceKey) => deps.devices.check(member, deviceKey, null),
    approvalMode: (member, skill, hash, approval) => deps.skills.approvalMode(member, skill, hash, approval),
    ownPressOnly: (companyId, run, frame) => ownPressOnly(companyId, run, frame),
  })

  /**
   * May this write go only with its own press on its own card? The one place that says when a list's press may stand for a
   * person's own (the run's view, the list's press and every permit ask here): a write the company marked for this very
   * approval, with no file. To take the feature away, answer `frame.confirm === 'person'`.
   */
  function ownPressOnly(companyId: string, run: Pick<FrameRunRow, 'approvalSeq'>, frame: FrameRow): boolean {
    return frame.confirm === 'person'
      && !(run.approvalSeq !== null && promiseFrameOf(frame).files === undefined && deps.skills.sendMarked(companyId, run.approvalSeq, frame.idx))
  }

  /** Permit + 5 s + 30 s on both clocks, from this write's permit (a restart counts from the start). */
  function pastWindow(w: FrameWriteRow, now: number): boolean {
    const window = BROWSER_FRAME_TIMES.permit + BROWSER_FRAME_TIMES.grace
    if (now < ms(w.permittedAt) + window) return false
    const mono = Math.floor(monotonic.monoMs())
    const sameStart = w.permittedBoot === monotonic.bootId && w.permittedMonoMs !== null
    return (sameStart ? mono - (w.permittedMonoMs as number) : mono) >= window
  }

  /**
   * When a run not ended ends by its times: a waiting one at its card's time (a Skill's or a draft's: after its preview's
   * too, which it is made before), any other at its hour.
   */
  const endsAt = (companyId: string, run: FrameRunRow): number =>
    run.state === 'waiting' ? Math.min(ms(run.createdAt) + browserFrameApproveMs(run.source, repo(companyId).draftRun(run.id) !== null), ms(run.expiresAt)) : ms(run.expiresAt)

  /** `RunEnds`: the run ended, its unused frames gone (a permitted write is left to its report or time-out). */
  function endRun(companyId: string, run: FrameRunRow, reason: string, now: number, outcome: 'stopped' | 'unknown' = 'stopped'): void {
    const r = repo(companyId)
    r.setRunState(run.id, run.state, 'ended', { endReason: reason, endedAt: iso(now) })
    // A run under test that ends with no result (the app's stop, its time, the gate, leaving…) keeps one: how it stopped.
    if (r.isTrial(run.id) && !trialResultOf(companyId, run.id)) keepTrialResult(companyId, run, { outcome, code: TRIAL_CODE_RE.test(reason) ? reason : 'ended', frame: null, card: null }, now)
    // `RunEnds` (PressLife.tla): a confirmation not used yet is gone with its run.
    for (const p of r.presses(run.id)) if (p.state === 'waiting' || p.state === 'pressed') r.setPressState(run.id, p.seq, p.state, 'gone')
    requests.runEnded(companyId, run.id)
  }

  /**
   * A run under test's one result, from the run's own rows (who, which PC, which Skill version — or which draft at which
   * version): never from the request.
   */
  function keepTrialResult(companyId: string, run: FrameRunRow, v: Pick<BrowserTrialResult, 'outcome' | 'code' | 'frame' | 'card'>, now: number): void {
    const r = repo(companyId)
    // A draft's trial (no longer started: a run from before this server) keeps no result.
    if (r.runDraft(run.id)) return
    r.insertTrialResult({
      runId: run.id, skill: run.skill as string, declarationHash: run.declarationHash as string, files: run.files as string,
      approvalSeq: run.approvalSeq as number, userId: run.userId, deviceId: run.deviceId, ...v, at: iso(now),
    })
  }

  /** A Skill's run under test's result as kept, or null while it has none. */
  function trialResultOf(companyId: string, runId: string): BrowserTrialResult | null {
    return repo(companyId).trialResult(runId)
  }

  /**
   * `Expire` (PressLife.tla): a confirmation not used yet is good for `BROWSER_PRESS_HOLD_MS` from its registration, by the
   * monotonic clock of the process that registered it (another start: gone; the wall clock turned back never extends it).
   */
  function pressExpired(p: FramePressRow): boolean {
    return p.registeredBoot !== monotonic.bootId || monotonic.monoMs() - p.registeredMonoMs >= BROWSER_PRESS_HOLD_MS
  }

  /**
   * The run's latest confirmation, judged for a press or a permit (`MayPermit`'s press half): named by `seq`, the latest of
   * the run (`REPLACED` otherwise), not used, not expired (marked `gone` then), with the same fingerprint. `want`: the
   * state the caller needs (`waiting` or `pressed` to press; `pressed` to permit).
   */
  function pressCheck(companyId: string, runId: string, seq: number, fingerprint: string, want: 'press' | 'permit'): Outcome<FramePressRow> {
    const r = repo(companyId)
    const all = r.presses(runId)
    const p = all.find(x => x.seq === seq)
    if (!p) return want === 'permit' ? refuse('conflict', W.pressRequired, { code: 'BROWSER_PRESS_REQUIRED' }) : missing()
    if (p.seq !== all[all.length - 1].seq) return refuse('conflict', W.pressReplaced, { code: 'BROWSER_PRESS_REPLACED' })
    if (p.state === 'used') return refuse('conflict', W.pressUsed, { code: 'BROWSER_PRESS_USED' })
    if (p.state === 'gone') return refuse('conflict', W.pressExpired, { code: 'BROWSER_PRESS_EXPIRED' })
    if (pressExpired(p)) {
      r.setPressState(runId, p.seq, p.state, 'gone')
      return refuse('conflict', W.pressExpired, { code: 'BROWSER_PRESS_EXPIRED' })
    }
    if (p.fingerprint !== fingerprint) return refuse('conflict', W.pressMismatch, { code: 'BROWSER_PRESS_MISMATCH' })
    if (want === 'permit' && p.state !== 'pressed') return refuse('conflict', W.pressRequired, { code: 'BROWSER_PRESS_REQUIRED' })
    return ok(p)
  }

  /**
   * `ServerSettlesUnknown`, the run's times and its work's end, on every touch. A Skill run allows one work run
   * (`BROWSER_RUN_WORK_TAKEN`), so once that run is over an `open` run with no write `permitted` can permit nothing that
   * matters any more: it ends (`work-ended`) instead of holding the domain to its hour. A write `permitted` (it may be on
   * its way) or `unknown` (the run `locked`) keeps the run, and so the domain, as before.
   */
  function settle(companyId: string, found: FrameRunRow, now: number): FrameRunRow {
    const r = repo(companyId)
    const inFlight = r.writes(found.id).find(w => w.state === 'permitted')
    if (inFlight && pastWindow(inFlight, now) && r.setWriteState(found.id, inFlight.seq, 'permitted', 'unknown', { settledAt: iso(now), reason: 'no-answer' })) {
      r.setRunState(found.id, 'open', 'locked', {})
      requests.pageReported(companyId, found.id, inFlight.seq, 'unknown')
    }
    const run = r.run(found.id) as FrameRunRow
    // A run of a source this build does not know (fail closed: design memo 「記録からSkillの下書き」 §6)
    // ends on its first touch: its frames were never read the way this build reads them, so nothing more is permitted.
    // A `locked` one (a write in doubt) keeps the domain to its hour, as for every source (review of #889).
    if ((run.state === 'open' || run.state === 'waiting') && !KNOWN_SOURCES.includes(run.source)) endRun(companyId, run, UNKNOWN_SOURCE, now)
    else if (run.state !== 'ended' && now >= endsAt(companyId, run)) endRun(companyId, run, 'expired', now)
    else if (workOver(companyId, run)) endRun(companyId, run, WORK_ENDED, now)
    return r.run(found.id) as FrameRunRow
  }

  /** An open Skill run (or a draft's run: one work run too) whose one work run is over, with no write `permitted` (`settle`). */
  function workOver(companyId: string, run: FrameRunRow): boolean {
    if (run.state !== 'open' || !deps.workRunOver || (run.source !== 'skill' && !repo(companyId).draftRun(run.id))) return false
    if (repo(companyId).writes(run.id).some(w => w.state === 'permitted')) return false
    return deps.workRunOver(companyId, run.id)
  }

  function view(companyId: string, run: FrameRunRow): BrowserFrameRunView {
    const r = repo(companyId)
    const usable = run.state === 'open' || run.state === 'waiting'
    return {
      runId: run.id, state: run.state, endReason: run.endReason, host: run.host, source: run.source, skill: run.skill,
      ...(r.isTrial(run.id) ? { trial: true as const } : {}),
      ...((d) => (d ? { draft: { id: d.draftId, version: d.draftVersion } } : {}))(r.draftRun(run.id) ?? r.runDraft(run.id)),
      planHash: run.planHash, needsApproval: run.state === 'waiting', approval: run.approval,
      createdAt: run.createdAt, expiresAt: run.expiresAt, endedAt: run.endedAt,
      frames: r.frames(run.id).map((f) => {
        const p = promiseFrameOf(f)
        return {
          frame: f.idx, method: f.method, path: f.path, ...(f.query !== null ? { query: f.query } : {}),
          fields: p.fields as Record<string, string>, max: f.max, used: f.used,
          left: usable ? f.max - f.used : 0,
          ...(p.body ? { body: [...p.body] } : {}), ...(p.bind ? { bind: { ...p.bind } } : {}),
          ...(f.confirm === 'person' ? { confirm: 'person' as const, ...(p.show ? { show: { ...p.show } } : {}), ...(p.showAll ? { showAll: true as const } : {}), ...(p.button !== undefined ? { button: p.button } : {}), ...(p.money ? { money: [...p.money] } : {}), ...(p.files ? { files: { ...p.files } } : {}), ...(p.anyFile ? { anyFile: true as const } : {}) } : {}),
          ...(f.confirm === 'person' && !ownPressOnly(companyId, run, f) ? { listed: true as const } : {}),
          ...(p.receipt ? { receipt: { ...p.receipt } } : {}),
        }
      }),
      writes: (() => {
        const confirms = new Map(r.confirms(run.id).map(c => [c.seq, c]))
        const checked = new Set(r.refusalChecks(run.id))
        return r.writes(run.id).map(w => {
          const c = confirms.get(w.seq)
          // A refused write never read again and found unchanged may be answered about like an unknown one.
          const doubtful = w.state === 'unknown' || (w.state === 'refused' && !checked.has(w.seq))
          return {
            write: w.seq, frame: w.frameIdx, state: w.state, permittedAt: w.permittedAt, settledAt: w.settledAt,
            confirmableAt: doubtful && !c ? iso(ms(w.permittedAt) + BROWSER_FRAME_TIMES.permit + BROWSER_FRAME_TIMES.grace) : null,
            confirmed: c ? { answer: c.answer, by: c.confirmedBy, at: c.confirmedAt } : null,
            ...(w.state === 'refused' ? { checked: checked.has(w.seq) } : {}),
          }
        })
      })(),
    }
  }

  /** The member's own run (anyone else's, another company's: the same 404 as none). */
  function ownRun(member: Member, runId: string): FrameRunRow | null {
    if (!RUN_ID_RE.test(runId)) return null
    const run = repo(member.companyId).run(runId)
    return run && run.userId === member.userId ? run : null
  }

  /**
   * The gate of start, approve and every permit, in this order: this PC (and the run's own registration), the company's
   * mode with the member's and the site's level allowing writes, the AI stop, the person's own level (変えてよい).
   */
  function gate(member: Member, host: string, deviceKey: string | undefined, run: FrameRunRow | null): Outcome<{ deviceId: string }> {
    const pc = deps.devices.check(member, deviceKey, null)
    if (!pc.ok) return pc
    if (run && run.deviceId !== pc.value.deviceId) {
      return refuse('conflict', BROWSER_DEVICE_WORDS.refusals.BROWSER_DEVICE_ELSEWHERE, { code: 'BROWSER_DEVICE_ELSEWHERE' })
    }
    const settings = deps.browserPolicy(member)
    const site = settings.sites.find(s => s.host === host)
    if (settings.mode !== 'on' || !site || !levelAllows(site.level, 'write')) return refuse('conflict', W.notAllowed, { code: 'BROWSER_NOT_ALLOWED' })
    if (browserAiStopped(deps.aiStops(member))) return refuse('conflict', W.aiStopped, { code: 'BROWSER_AI_STOPPED' })
    if (!deps.siteGrants.allows(member, host, 'write')) return refuse('forbidden', W.notGranted, { code: 'BROWSER_TYPE_NOT_GRANTED' })
    return ok({ deviceId: pc.value.deviceId })
  }

  /**
   * A Skill run's Skill as read before the transaction: still exactly what the run started on — the declaration (and
   * domain), the folder version (the steps' text: a change needs the card again, so the run ends) and the approval row —,
   * and, asked inside the transaction, that row still the skill's latest, in force (not revoked, superseded or given
   * another mode since: independent review of ⑤a).
   */
  function sameSkill(member: Member, run: FrameRunRow, now: Outcome<BrowserSkillApproved>): Refusal | null {
    if (!now.ok) return now
    // The declaration and domain compared here are a second layer: another declaration has another approval row, which
    // `stillApproved` (the run's own row still the latest) refuses by itself.
    if (now.value.declarationHash !== run.declarationHash || now.value.frames.domain !== run.host || now.value.files !== run.files
      || !deps.skills.stillApproved(member, run.skill as string, run.declarationHash as string, run.approvalSeq as number)) {
      return refuse('conflict', W.skillChanged, { code: 'BROWSER_SKILL_CHANGED' })
    }
    return null
  }

  /**
   * A draft's run, judged now: its draft still the author's own at exactly the version the run read (a draft changed,
   * deleted or past its days since is not what the card showed). At the approval and every permit.
   */
  function draftNow(member: Member, d: { draftId: string; draftVersion: string }): Refusal | null {
    if (!deps.drafts) return refuse('conflict', W.draftChanged, { code: 'BROWSER_SKILL_DRAFT_CHANGED' })
    const read = deps.drafts.forRun(member, d.draftId, d.draftVersion)
    if (read.ok) return null
    // An admin's decision says its own reason (review of #1652); anything else is "changed or gone".
    if (read.body.code === 'BROWSER_SKILL_DRAFT_DECLINED') return refuse('conflict', W.draftDeclined, { code: 'BROWSER_SKILL_DRAFT_DECLINED' })
    if (read.body.code === 'BROWSER_SKILL_DRAFT_REVOKED') return refuse('conflict', W.draftRevoked, { code: 'BROWSER_SKILL_DRAFT_REVOKED' })
    return refuse('conflict', W.draftChanged, { code: 'BROWSER_SKILL_DRAFT_CHANGED' })
  }

  /**
   * What a run's frames rest on, judged now (at the approval, every permit, a press and an application's admission): a
   * Skill run's approval (`skillNow`, read before the transaction), or a draft's run's draft — else nothing.
   */
  function sameSource(member: Member, run: FrameRunRow, skillNow: Outcome<BrowserSkillApproved> | null): Refusal | null {
    if (skillNow) return sameSkill(member, run, skillNow)
    const fromDraft = repo(member.companyId).draftRun(run.id)
    return fromDraft ? draftNow(member, fromDraft) : null
  }

  /** A held write's target as the ledger keeps it (its hash only: the path is never kept as text). */
  const targetOf = (request: BrowserFrameRequest): string => hashCanonical(canonicalJson(browserWriteTarget(request)))

  /**
   * The business steps' own sends (step-sends.ts), read before a transaction: what a run of this consultation is refused
   * for. A company Skill: that another step names it. A one-off plan or a draft: that it may write where such a Skill
   * writes and the consultation's own step does not — or, when where that is cannot be known, anywhere the own step
   * does not write.
   */
  async function stepOnlyOf(member: Member, conversationId: string | null) {
    const { own, others } = deps.sendRules?.stepSkills(member, conversationId) ?? { own: [], others: [] }
    const theirs = others.length > 0 ? await deps.skills.declaredWrites(member.companyId, others) : []
    const mine = (theirs === null || theirs.length > 0) && own.length > 0 ? await deps.skills.declaredWrites(member.companyId, own) ?? [] : []
    type Write = Parameters<typeof browserFramesMayMeet>[0]
    // A letter's case or a trailing `/` sends to the same place on many sites: asked without them, as this only refuses.
    // An unreserved character written as `%XX` is that character (RFC 3986): another spelling of the same address.
    const spelled = (s: string) => s.replace(/%[0-9a-f]{2}/gi, (m) => {
      const c = String.fromCharCode(parseInt(m.slice(1), 16))
      return /[a-z0-9._~-]/i.test(c) ? c : m
    })
    const plain = (w: Write): Write => ({ ...w, path: spelled(w.path).replace(/\/+$/, '').toLowerCase(), query: w.query === null ? null : spelled(w.query) })
    const no = (words: string, code: string) => refuse('conflict', words, { code })
    return (run: { source: string; skill: string | null; host: string }, writes: readonly Write[]): Refusal | null => {
      if (run.source === 'skill') return others.includes(parseBrowserSkillPath(run.skill as string)?.name ?? '') ? no(W.stepOnly, 'BROWSER_SKILL_STEP_ONLY') : null
      const meets = (declared: typeof mine, write: (typeof writes)[number]) => declared.some(d => d.domain === run.host && d.writes.some(o => browserFramesMayMeet(plain(write), plain(o))))
      const notMine = writes.filter(w => !meets(mine, w))
      if (theirs === null) return notMine.length > 0 ? no(W.stepUnread, 'BROWSER_SKILL_STEP_UNREAD') : null
      return notMine.some(w => meets(theirs, w)) ? no(W.stepOnly, 'BROWSER_SKILL_STEP_ONLY') : null
    }
  }

  /** The run's promise in force (the first one and the person's additions), or null when the run has none. */
  function promiseOf(companyId: string, runId: string) {
    const r = repo(companyId)
    const first = r.promise(runId)
    if (first === null) return null
    return browserPromiseState(JSON.parse(first) as BrowserRunPromiseInput, r.promiseAdds(runId).map(a => JSON.parse(a) as BrowserRunPromiseAddition))
  }

  /**
   * `ServerKeepsDoubt` (LedgerLife.tla): the earlier writes in doubt on this domain for this member's account whose frame
   * may meet one of `writes` (all of them when `writes` is null). Never judged by time: a doubt stays until the person
   * answers it or the site's answer comes (late, or read back by the app).
   */
  function doubtsFor(companyId: string, host: string, userId: string, writes: readonly BrowserSkillWrite[]): BrowserFrameDoubt[] {
    return repo(companyId).ledgerDoubts(host, ledgerAccountOf(userId)).flatMap((d) => {
      const frame = { method: d.frame.method, path: d.frame.path, query: d.frame.query, fields: JSON.parse(d.frame.fields) as Record<string, string> }
      if (!writes.some(w => browserFramesMayMeet(w, frame))) return []
      return [{
        runId: d.runId, write: d.seq,
        frame: { method: frame.method, path: frame.path, ...(frame.query !== null ? { query: frame.query } : {}), fields: frame.fields },
        permittedAt: d.permittedAt, confirmableAt: iso(ms(d.permittedAt) + BROWSER_FRAME_TIMES.permit + BROWSER_FRAME_TIMES.grace),
      }]
    })
  }

  const planHashOf = (member: Member, f: StartFrames) => hashCanonical(canonicalJson({
    company: member.companyId, user: member.userId, host: f.host, source: f.source, skill: f.skill, declarationHash: f.declarationHash,
    // A frame's query is part of what the card shows and the person approves (absent when none: a plan without queries
    // hashes as before).
    files: f.files, writes: f.writes.map(w => ({ method: w.method, path: w.path, ...(w.query !== null ? { query: w.query } : {}), max: w.max, fields: { ...w.fields } })),
    ...(f.anyFile ? { anyFile: true } : {}),
  }))

  /** What a start's body names: a Skill (its approved frames, read now) or an ad-hoc plan (checked as a declaration). */
  async function framesOf(member: Member, body: Record<string, unknown>): Promise<Outcome<StartFrames>> {
    if ([own(body, 'skill'), own(body, 'plan'), own(body, 'draft')].filter(Boolean).length !== 1) return bad()
    if (own(body, 'draft')) {
      // A run of the member's own draft, for real (owner decision 2026-12-23): its frames are the draft's declaration as the
      // server stored it — never wider than what the author's own recordings gave (services/browser-skill-drafts.ts) —,
      // its steps the draft's `SKILL.md`, sealed as a company Skill's would be. **Never pre-approved**: the person approves
      // the plan on the card (［任せる］) before anything is sent; `{made}` fits only what this same run made (the permit's
      // check, as for a Skill). The gate below is every permit's (the site's setting, the person's right, this PC).
      if (!deps.drafts) return refuse('conflict', W.draftChanged, { code: 'BROWSER_SKILL_DRAFT_CHANGED' })
      const d = body.draft
      if (!isMap(d) || !keysWithin(d, ['id', 'version'])) return bad()
      const read = deps.drafts.forRun(member, d.id, d.version)
      if (!read.ok) return read
      const t = read.value
      // A query value the recording could not keep (`?return={x}`) would let the AI choose where a write goes: refused,
      // with the reason, until the value is written in the draft (the AI asks the person; the card then shows it).
      if (t.declaration.writes.some(w => w.query !== null && w.query !== undefined && browserSkillQueryHasPlaceholder(w.query))) {
        return refuse('conflict', W.draftQueryOpen, { code: 'BROWSER_DRAFT_QUERY_OPEN' })
      }
      // A write the person sends from ACB (`confirm: person`): only from an app that knows the press, as for a Skill.
      // So is one going where the app stopped a write while the author showed the work, whatever this draft was made from:
      // its frame waits for their press and shows every field, as a one-off plan's does.
      const stopped = deps.drafts.stoppedIn(member, t.declaration)
      // A write whose fields the recordings never named (none sent, unread, masked, too many) promises none of them: every
      // field it carries is asked of the person, once each (`body: []` and no `bind`; review of #1652) — whatever `body` or
      // `bind` the draft wrote, since nothing recorded backs it. A person's own send (`confirm: person`) shows every field anyway. An entry missing
      // counts as unknown. A company Skill's and a one-off plan's writes are unchanged.
      const writes = t.declaration.writes.map((w, i) => (stopped[i] !== null && w.confirm !== 'person' ? { ...pressedWhole(w), ...(w.receipt ? { receipt: w.receipt } : {}) } : t.fieldsUnknown[i] !== false && w.confirm !== 'person' ? fieldsAsked(w) : w))
      const unknownPress = pressRefusal(writes, body.press)
      if (unknownPress) return unknownPress
      return ok({
        host: t.declaration.domain, source: 'adhoc', skill: null, declarationHash: null, files: null, writes,
        afterRead: t.declaration.afterRead, neverRead: t.declaration.neverRead, accountMarker: t.declaration.accountMarker?.meta ?? null,
        preApproved: false, approval: null,
        steps: browserSkillStepsSeal(browserSkillStepsText(t.steps.length > 0 ? [{ name: 'SKILL.md', text: t.steps }] : []), text => tokenDigest.digest(text)),
        draft: { id: t.id, version: t.version },
      })
    }
    if (own(body, 'skill')) {
      if (typeof body.skill !== 'string' || body.skill.length === 0 || body.skill.length > BROWSER_SKILL_REF_MAX) return bad()
      // A Skill path, or a name only when exactly one Skill of it is there for this member (never a guess); the run keeps
      // the path (two departments may each have a Skill of one name).
      const which = await deps.skills.resolve(member, body.skill)
      if (!which.ok) return which
      const approved = await deps.skills.approvedFrames(member, which.value)
      if (!approved.ok) return approved
      const a = approved.value
      // A write the person sends from ACB (`confirm: person`) needs the server's held-write confirmation, which this server
      // does not have yet: such a Skill never starts a run (closed, not "sent without the press"; browser design 12-22 §2-3).
      // An app that knows the press asks with `press: 1` (only after this refusal: an older server refuses the key); an
      // older app never does, and such a Skill never starts for it (closed, not "sent without the press").
      const unknownPress = pressRefusal(a.frames.writes, body.press)
      if (unknownPress) return unknownPress
      // The steps the operator may be handed: exactly the text of this folder version (the app checks its copy against it).
      const steps = await deps.skills.stepsSeal(member, a.skill, a.files)
      if (!steps) return refuse('conflict', W.skillChanged, { code: 'BROWSER_SKILL_CHANGED' })
      return ok({
        host: a.frames.domain, source: 'skill', skill: a.skill, declarationHash: a.declarationHash, files: a.files, writes: a.frames.writes,
        afterRead: a.frames.afterRead, neverRead: a.frames.neverRead, accountMarker: a.frames.accountMarker?.meta ?? null,
        preApproved: a.mode === 'pre_approved' && !a.needsRunCard, approval: a.approval, steps, draft: null,
      })
    }
    const plan = body.plan
    if (!isMap(plan) || !keysWithin(plan, ['domain', 'writes'])) return bad()
    // The same strict rules as a Skill's `browser.yaml` (exact keys, limits, paths, `_method`, no login / CSRF field).
    const parsed = browserSkillDeclarationFrom({ domain: plan.domain, writes: plan.writes })
    if (!parsed.ok) return refuse('bad-request', BROWSER_SKILL_PROBLEM_WORDS[parsed.problem], { code: 'BROWSER_FRAME_BAD_PLAN' })
    // The AI wrote it: narrower than a reviewed declaration — every path begins with a literal segment (never "any path").
    // And never `{made}` (only a reviewed company Skill's declaration says "only what this run made").
    const adhoc = browserAdhocWritesProblem(parsed.declaration.writes)
    if (adhoc) return refuse('bad-request', adhoc === 'made' ? W.madePlan : adhoc === 'query' ? W.queryPlan : adhoc === 'confirm' ? W.confirmPlan : W.widePlan, { code: 'BROWSER_FRAME_BAD_PLAN' })
    // A write that may be a send the member decided to press themselves (a draft of theirs) keeps that press in a one-off run
    // too: the plan stays as asked, only its frame waits for the person. Only from an app that says it knows the press.
    const pressed = deps.drafts?.personSendsIn(member, parsed.declaration) ?? []
    if (pressed.includes(true) && body.press === undefined) return refuse('conflict', W.draftPersonSends, { code: 'BROWSER_SKILL_DRAFT_PERSON_SENDS' })
    // Its domain must be a registered one with writes allowed: the gate below (the same check as every permit's).
    // An ad-hoc plan is never pre-approvable: the person approves it on the card.
    // An AI-written plan binds nothing: its frames carry no promise fields (only a reviewed Skill's do).
    return ok({
      host: parsed.declaration.domain, source: 'adhoc', skill: null, declarationHash: null, files: null,
      writes: parsed.declaration.writes.map((w, i) => (pressed[i] ? pressedWhole(w) : { method: w.method, path: w.path, query: w.query, max: w.max, fields: w.fields })),
      afterRead: [], neverRead: [], accountMarker: null, preApproved: false, approval: null, steps: null, draft: null,
    })
  }

  /** The 準備の1枚 with what it was about, as the server read it: the site (a Skill's own when it names one) and the Skill's
   *  path the member can read (null: none named, or not found for them). `readiness` answers the first; `ask` keys on the rest. */
  async function readinessRead(member: Member, query: { host?: string; skill?: string }, deviceKey?: string): Promise<Outcome<BrowserReadinessRead>> {
    const badAsk = () => refuse('bad-request', READINESS_BAD, { code: 'BROWSER_READINESS_BAD_REQUEST' })
    const { host: askedHost, skill } = query
    if (askedHost === undefined && skill === undefined) return badAsk()
    if (skill !== undefined && (skill.length === 0 || skill.length > BROWSER_READINESS_REF_MAX)) return badAsk()
    const named = askedHost === undefined ? undefined : normalizeBrowserHost(askedHost)
    if (askedHost !== undefined && (!named || named !== askedHost)) return badAsk()

    let skillState: BrowserReadinessFacts['skill'] = null
    let resolvedSkill: string | null = null
    let host = named
    if (skill !== undefined) {
      const which = await deps.skills.resolve(member, skill)
      if (which.ok) resolvedSkill = which.value
      const approved = which.ok ? await deps.skills.approvedFrames(member, which.value) : which
      if (approved.ok) {
        if (host !== undefined && host !== approved.value.frames.domain) return badAsk()
        host = approved.value.frames.domain
        skillState = 'ok'
      } else {
        skillState = readinessSkillFact(approved.body.code)
      }
    }

    const pc = deps.devices.check(member, deviceKey, null)
    const policy = deps.browserPolicy(member)
    const site = host === undefined ? undefined : policy.sites.find(s => s.host === host)
    const facts: BrowserReadinessFacts = {
      pc: pc.ok ? 'enabled' : readinessPcFact(pc.body.code),
      companyOn: policy.mode === 'on',
      // A Skill not read (so no site known): its own condition is told; the site is not judged on top of it.
      site: host === undefined ? 'write' : !site ? 'none' : levelAllows(site.level, 'write') ? 'write' : 'read',
      aiStopped: browserAiStopped(deps.aiStops(member)),
      personWrites: host === undefined ? true : deps.siteGrants.allows(member, host, 'write'),
      skill: skillState,
    }
    const view = browserWriteReadiness(facts, clock.now())
    // The admins' part read by an owner or admin is theirs to do (`ask` below refuses them): the app offers no 「管理者に頼む」.
    const own = !view.ready && view.next.who === 'admin' && hasFullAccess(member.role)
    return ok({ view: own ? { ...view, next: { ...view.next, canAct: true } } : view, host, skillPath: resolvedSkill })
  }

  // 「管理者に頼む」 (the end of this file): the readiness below read again, then the owners' and admins' inbox.
  const asks = deps.asks ? createBrowserAskService({ ...deps.asks, clock, ids, companyData, readiness: readinessRead }) : null

  const frames = {
    pastWindow,

    /**
     * 「ブラウザ操作」's 準備の1枚: the facts this gate asks before a write, told apart, and the one next thing to do.
     * `host`: the site (a registered domain's spelling); `skill`: a company Skill's name or path. One of them at least;
     * with a Skill, the site is its declaration's domain (a different `host` is a bad request: two questions in one).
     */
    async readiness(member: Member, query: { host?: string; skill?: string }, deviceKey?: string): Promise<Outcome<BrowserReadinessView>> {
      const r = await readinessRead(member, query, deviceKey)
      return r.ok ? ok({ ...r.value.view, recordingFormat: BROWSER_RECORDING_FORMAT_TAKEN }) : r
    },

    /**
     * Who holds a domain for the operator runs' start (step ⑤b, services/browser-runs.ts): the run not ended there (its id,
     * member, source and state — the operator run's budget is chosen from the last two — and when it ends by its times, ms:
     * an operator run naming it never outlives it), `busy` while an ended run's write to it may still be on its way, else
     * null. Time-outs judged first.
     */
    holderOn(companyId: string, host: string): { runId: string; userId: string; source: FrameRunRow['source']; draft?: true; state: FrameRunRow['state']; endsAt: number } | 'busy' | null {
      const now = clock.nowMs()
      const r = repo(companyId)
      const live = r.liveRunOn(host)
      if (live) settle(companyId, live, now)
      const still = r.liveRunOn(host)
      if (still) return { runId: still.id, userId: still.userId, source: still.source, ...(r.draftRun(still.id) ? { draft: true as const } : {}), state: still.state, endsAt: endsAt(companyId, still) }
      for (const ended of r.runsInFlightOn(host)) settle(companyId, ended, now)
      return r.runsInFlightOn(host).length > 0 ? 'busy' : null
    },

    /**
     * What these runs sent, for the list of who used which site (services/browser-runs.ts `list`; it decides who may read
     * it): each settled first, as on every touch, so a send silent past its time is said to be unknown. Never a value,
     * a path or a draft's name. A run not of this company is not in the answer.
     */
    sendsOf(companyId: string, runIds: readonly string[]): Map<string, BrowserFrameRunSends> {
      return transactions.run(() => {
        const now = clock.nowMs()
        const r = repo(companyId)
        const found = runIds.map(id => r.run(id)).filter((run): run is FrameRunRow => run !== null).map(run => settle(companyId, run, now))
        const doubts = new Set(r.writesInDoubt().map(d => `${d.runId}:${d.seq}`))
        return new Map(found.map((run) => {
          const answers = new Map(r.confirms(run.id).map(c => [c.seq, c.answer]))
          const sends = r.writes(run.id).map(w => ({
            at: w.permittedAt, outcome: SEND_OUTCOME[w.state], answer: answers.get(w.seq) ?? null,
            inDoubt: w.state !== 'permitted' && doubts.has(`${run.id}:${w.seq}`),
          }))
          return [run.id, { skill: run.skill, approvedAt: run.approvedAt, sends }]
        }))
      })
    },

    /** The runs with a send that may be in doubt (one still on its way too: `sendsOf` says which). */
    runsInDoubt(companyId: string): string[] {
      return [...new Set(repo(companyId).writesInDoubt().map(d => d.runId))]
    },

    /**
     * POST /browser-frame-runs { skill } | { plan: { domain, writes } } (+ conversationId?, forStep?) with the PC's key header: a
     * run with its frames, built here. `waiting` until the person approves the plan on the card, or `open` at once for a
     * pre-approved Skill version whose text nobody changed since. A waiting run carries a **one-time approval value**
     * (`approvalToken`), answered here only — never by `get` or anything else — so only the app's main process that
     * started the run (and shows the card) can approve it; only its sha256 is stored. A member has at most one waiting
     * run: a new start ends the older one (`superseded`; its card can no longer approve).
     */
    async start(member: Member, body: unknown, deviceKey?: string): Promise<Outcome<BrowserFrameRunStart>> {
      if (!isMap(body) || !keysWithin(body, ['skill', 'plan', 'draft', 'conversationId', 'press', 'trial', 'forStep', 'attach'])) return bad()
      const forStep = own(body, 'forStep') ? readForStep(body.forStep) : null
      if (own(body, 'forStep') && !forStep) return bad()
      if (own(body, 'press') && body.press !== 1 && body.press !== 2) return bad()
      // 事前テスト: a company Skill's run that writes nothing (never an ad-hoc plan: there is no reviewed version to vouch for).
      // A draft is run for real, never under test (owner decision 2026-12-23; no released app asks a draft's trial).
      const trial = own(body, 'trial')
      if (trial && body.trial !== 1) return bad()
      if (trial && own(body, 'draft')) return refuse('bad-request', W.draftNoTrial, { code: 'BROWSER_FRAME_BAD_PLAN' })
      if (trial && !own(body, 'skill')) return refuse('bad-request', W.trialPlan, { code: 'BROWSER_FRAME_BAD_PLAN' })
      // Files with no company Skill (a one-off plan or the member's own draft): said once, at the start, by an app that can
      // show every field of a write. Never for a Skill (its declaration names its file fields; so no test run either, which only
      // a Skill has) or a step's work.
      const attach = own(body, 'attach')
      if (attach && (body.attach !== 1 || own(body, 'skill') || own(body, 'forStep'))) return bad()
      if (attach && body.press !== 2) return refuse('conflict', W.personPressWhole, { code: 'BROWSER_SKILL_PERSON_PRESS_WHOLE' })
      if (body.conversationId !== undefined && (typeof body.conversationId !== 'string' || !CONVERSATION_RE.test(body.conversationId))) return bad()
      const framed = await framesOf(member, body)
      if (!framed.ok) return framed
      const f: StartFrames = attach ? { ...framed.value, anyFile: true, writes: framed.value.writes.map(withFiles) } : framed.value
      const stepOnly = await stepOnlyOf(member, (body.conversationId as string | undefined) ?? null)
      return transactions.run((): Outcome<BrowserFrameRunStart> => {
        const passed = gate(member, f.host, deviceKey, null)
        if (!passed.ok) return passed
        // A Skill's approval revoked or replaced (another mode included) since the read above: nothing is started.
        if (f.source === 'skill' && !deps.skills.stillApproved(member, f.skill as string, f.declarationHash as string, f.approval as number)) {
          return refuse('conflict', W.skillChanged, { code: 'BROWSER_SKILL_CHANGED' })
        }
        // A test run sends nothing, so it is asked for from anywhere.
        const closed = trial ? null : stepOnly(f, f.writes)
        if (closed) return closed
        const now = clock.nowMs()
        const r = repo(member.companyId)
        // At most one waiting run per member (a partial unique index too): the older card is replaced, its domain freed.
        for (const older of r.unsettledRunsOf(member.userId)) {
          if (older.state === 'waiting') endRun(member.companyId, older, 'superseded', now)
        }
        // A busy answer says the latest the holder can keep the domain (`freeAt`), so the AI can say roughly when it frees up.
        const busy = (until: number) => refuse('conflict', W.busy, { code: 'BROWSER_RUN_BUSY', freeAt: iso(until) })
        const holder = r.liveRunOn(f.host)
        if (holder) settle(member.companyId, holder, now)
        const live = r.liveRunOn(f.host)
        if (live) return busy(endsAt(member.companyId, live))
        // An ended run's write may still be on its way to this domain (its 5 s permit): the domain stays busy until that
        // write is recorded or times out, so two writes never travel to one site at once (independent review of ⑤a).
        for (const ended of r.runsInFlightOn(f.host)) settle(member.companyId, ended, now)
        const flying = r.runsInFlightOn(f.host).flatMap(run => r.writes(run.id).filter(w => w.state === 'permitted'))
        if (flying.length > 0) return busy(Math.max(...flying.map(w => ms(w.permittedAt) + BROWSER_FRAME_TIMES.permit + BROWSER_FRAME_TIMES.grace)))
        // An operator run (step ④) on this domain holds it too (step ⑤b: one lock across both kinds of run).
        const operating = deps.operatorRunOn?.(member.companyId, f.host)
        if (operating) return busy(operating.until)
        const approvalToken = f.preApproved ? null : ids.newToken()
        const run: FrameRunRow = {
          id: `bf_${ids.newToken().slice(0, 32)}`, userId: member.userId, host: f.host, deviceId: passed.value.deviceId,
          conversationId: (body.conversationId as string | undefined) ?? null, source: f.source, skill: f.skill,
          declarationHash: f.declarationHash, files: f.files, approvalSeq: f.approval, planHash: planHashOf(member, f),
          approvalTokenHash: approvalToken === null ? null : tokenDigest.digest(approvalToken),
          state: f.preApproved ? 'open' : 'waiting', approval: f.preApproved ? 'pre_approved' : null, approvedAt: f.preApproved ? iso(now) : null,
          endReason: null, createdAt: iso(now), expiresAt: iso(now + BROWSER_FRAME_TIMES.run), endedAt: null,
        }
        r.insertRun(run, f.writes.map((w, i) => ({ idx: i + 1, method: w.method, path: w.path, query: w.query, fields: canonicalJson({ ...w.fields }), max: w.max, promise: framePromiseColumn(w), confirm: w.confirm === 'person' ? 'person' as const : null })))
        // From a draft: named in the same transaction, while it waits for the card (the table takes it only then).
        if (f.draft) r.insertDraftRun(run.id, f.draft.id, f.draft.version, iso(now))
        // Under test from its start, in the same transaction (the table refuses it later): it can never be given a permit.
        if (trial) r.insertTrial(run.id, iso(now))
        // The business record it works for: this server says which wait of which step, or it is no step's work (it runs all the same).
        const mark = forStep && f.source === 'skill' && !trial && run.conversationId !== null ? deps.stepWorkOf?.(member, run.conversationId, forStep.record, f.skill as string) ?? null : null
        if (mark) r.insertRunStep(run.id, { recordId: mark.recordId, pluginId: mark.pluginId, step: mark.step, arrival: mark.arrival, list: forStep?.list ?? null }, iso(now))
        // The write ledger: earlier writes in doubt this run's frames may meet — the app asks the person before writing.
        const doubts = doubtsFor(member.companyId, f.host, member.userId, f.writes)
        return ok({ ...view(member.companyId, run), approvalToken, afterRead: [...f.afterRead], neverRead: [...f.neverRead], ...(f.accountMarker ? { accountMarker: f.accountMarker } : {}), doubts, ...(f.steps ? { steps: f.steps } : {}), ...(mark ? { forStep: { record: mark.recordId, title: mark.title } } : {}) })
      })
    },

    /** GET /browser-frame-runs/:runId: the member's own run (time-outs judged first). */
    get(member: Member, runId: string): Outcome<BrowserFrameRunView> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      return transactions.run(() => ok(view(member.companyId, settle(member.companyId, found, clock.nowMs()))))
    },

    /**
     * `PersonApproves` — POST /browser-frame-runs/:runId/approve { planHash, approvalToken } with the PC's key header: the
     * person approved the plan the card showed (its hash), with the one-time value only the start's answer carried. A Skill run is read again first: a declaration or folder version that moved
     * since the run started ends it (the card showed another version). Then `runCardShown` with the files of **this**
     * read — never a value from the request.
     */
    async approve(member: Member, runId: string, body: unknown, deviceKey?: string): Promise<Outcome<BrowserFrameRunView>> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      if (!isMap(body) || Object.keys(body).length !== 2 || typeof body.planHash !== 'string' || !HASH_RE.test(body.planHash)
        || typeof body.approvalToken !== 'string' || !TOKEN_RE.test(body.approvalToken)) return bad()
      const planHash = body.planHash
      const approvalHash = tokenDigest.digest(body.approvalToken)
      const skillNow = found.source === 'skill' ? await deps.skills.approvedFrames(member, found.skill as string) : null
      return transactions.run((): Outcome<BrowserFrameRunView> => {
        const now = clock.nowMs()
        const run = settle(member.companyId, found, now)
        if (run.state !== 'waiting') return refuse('conflict', run.state === 'ended' ? W.ended : W.notWaiting, { code: run.state === 'ended' ? 'BROWSER_RUN_ENDED' : 'BROWSER_RUN_NOT_WAITING' })
        if (run.approvalTokenHash === null || approvalHash !== run.approvalTokenHash) return refuse('forbidden', W.approvalRefused, { code: 'BROWSER_FRAME_APPROVAL_REFUSED' })
        if (planHash !== run.planHash) return refuse('conflict', W.planChanged, { code: 'BROWSER_FRAME_PLAN_CHANGED' })
        const passed = gate(member, run.host, deviceKey, run)
        if (!passed.ok) { endRun(member.companyId, run, String(passed.body.code ?? 'refused'), now); return passed }
        // A Skill's approval, or a draft as the card showed it (still the author's own at that version), unmoved.
        const moved = sameSource(member, run, skillNow)
        if (moved) { endRun(member.companyId, run, String(moved.body.code ?? 'refused'), now); return moved }
        if (!repo(member.companyId).setRunState(run.id, 'waiting', 'open', { approval: 'card', approvedAt: iso(now) })) {
          return refuse('conflict', W.notWaiting, { code: 'BROWSER_RUN_NOT_WAITING' })
        }
        // The card was shown for this version: the files are the ones the server read just now (equal to the run's).
        // A run under test does not count as the card shown: the real run still shows it once.
        if (skillNow && skillNow.ok && !repo(member.companyId).isTrial(run.id)) deps.skills.runCardShown(member, run.skill as string, skillNow.value.declarationHash, skillNow.value.files)
        return ok(view(member.companyId, repo(member.companyId).run(run.id) as FrameRunRow))
      })
    },

    /**
     * `ServerPermits` / `ServerRefuses` — POST /browser-frame-runs/:runId/permit { frame, request: { method, path, fields } }
     * with the PC's key header: one write's permit for one unit of that frame, **for a held write whose shape fits it**
     * (`browserFrameMismatch`, the one rule ⑤b's app asks too: method, path pattern, the body's `_method`, the frame's fixed
     * fields — never any other value). Refused (nothing taken) while not open, while a write is in flight, when the frame
     * is used up or the request does not fit; a refusal of the gate (or of the Skill's approval) also ends the run.
     */
    async permit(member: Member, runId: string, body: unknown, deviceKey?: string): Promise<Outcome<BrowserFramePermit>> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      if (!isMap(body) || !keysWithin(body, ['frame', 'request', 'check', 'press', 'application', 'files']) || !own(body, 'request') || !Number.isSafeInteger(body.frame) || (body.frame as number) < 1) return bad()
      // The files the app assembled into the write (`files`): their fields are checked against the frame below.
      const files = own(body, 'files') ? filesRefOf(body.files) : null
      if (own(body, 'files') && !files) return bad()
      // An application's page (services/browser-requests.ts): which one, which page, and the part the app holds now.
      const application = own(body, 'application') ? applicationRefOf(body.application) : null
      if (own(body, 'application') && !application) return bad()
      const frameIdx = body.frame as number
      // The person's press (`confirm: person`): its number and the fingerprint the app made just now from the write it holds.
      const press = own(body, 'press') ? pressRefOf(body.press) : null
      if (own(body, 'press') && !press) return bad()
      const request = requestOf(body.request)
      if (!request) return bad()
      // The promise's check (agent-browser.md "The run's promise"): read against the request's own path, segment by segment.
      const requestPath = request.path.split('?')[0]
      const check = own(body, 'check') ? readBrowserPermitCheck(body.check, browserPathSegments(requestPath).length) : null
      if (own(body, 'check') && !check) return bad()
      // The git read happens before the transaction; the approval row is looked at again inside it.
      const skillNow = found.source === 'skill' ? await deps.skills.approvedFrames(member, found.skill as string) : null
      const stepOnly = await stepOnlyOf(member, found.conversationId)
      return transactions.run((): Outcome<BrowserFramePermit> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        const run = settle(member.companyId, found, now)
        // A run under test is never given a permit (its table refuses the write row too).
        if (r.isTrial(run.id)) return refuse('conflict', W.trial, { code: 'BROWSER_RUN_TRIAL' })
        if (run.state === 'waiting') return refuse('conflict', W.notApproved, { code: 'BROWSER_RUN_NOT_APPROVED' })
        if (run.state === 'locked') return refuse('conflict', W.afterUnknown, { code: 'BROWSER_RUN_AFTER_UNKNOWN' })
        if (run.state === 'ended') return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
        const writes = r.writes(run.id)
        if (writes.some(w => w.state === 'permitted')) return refuse('conflict', W.inFlight, { code: 'BROWSER_RUN_WRITE_IN_FLIGHT' })
        const frame = r.frames(run.id).find(f => f.idx === frameIdx)
        if (!frame) return bad()
        if (frame.used >= frame.max) return refuse('conflict', W.usedUp, { code: 'BROWSER_FRAME_USED_UP' })
        const mismatch = browserFrameMismatch({ method: frame.method, path: frame.path, query: frame.query, max: frame.max, fields: JSON.parse(frame.fields) as Record<string, string> }, request, madeIds(r.made(run.id)))
        if (mismatch) return refuse('conflict', W.mismatch, { code: 'BROWSER_FRAME_MISMATCH', reason: mismatch })
        // A file goes only to a field its target declares (`files`, a `confirm: person` target's), or to any field of a run
        // started for files (`anyFile`: every frame of it needs the press below): anything else is refused, nothing taken
        // (the app refuses it first; the server decides).
        if (files) {
          const { files: declared = {}, anyFile } = promiseFrameOf(frame)
          if (!anyFile && Object.keys(files).some(k => !Object.prototype.hasOwnProperty.call(declared, k))) return refuse('conflict', W.fileNotDeclared, { code: 'BROWSER_FRAME_FILE_NOT_DECLARED' })
        }
        // A write the person sends from ACB (`MayPermit`, PressLife.tla): only with their press of the run's latest
        // confirmation, within its time, for a write with the very fingerprint they saw. Nothing is taken when refused.
        if (frame.confirm === 'person') {
          // An application's page instead: the member pressed that application (`pagePermitRefusal` below asks for it).
          if (!press && (!application || ownPressOnly(member.companyId, run, frame))) return refuse('conflict', W.pressRequired, { code: 'BROWSER_PRESS_REQUIRED' })
        }
        // A press that says 「もう一度送る」: for this one destination, and never a list row's.
        const resend = press ? r.resendPress(run.id, press.seq) : null
        if (press) {
          if (frame.confirm !== 'person' && !resend) return bad()
          const pressed = pressCheck(member.companyId, run.id, press.seq, press.fingerprint, 'permit')
          if (!pressed.ok) return pressed
          if (pressed.value.frameIdx !== frameIdx || (resend && (application || resend.target !== targetOf(request)))) return refuse('conflict', W.pressMismatch, { code: 'BROWSER_PRESS_MISMATCH' })
        }
        // The write ledger (`LedgerGuard`, LedgerLife.tla): an earlier write to this very target of this member's account,
        // in any run however old, whose result nobody knows → no permit until the person answers or the site's answer
        // comes. Nothing is taken and the run goes on (another target is not held up).
        const target = targetOf(request)
        if (r.ledgerDoubts(run.host, ledgerAccountOf(run.userId), target, run.id).some(d => d.target === target)) {
          return refuse('conflict', W.inDoubt, { code: 'BROWSER_WRITE_IN_DOUBT' })
        }
        // Once per record, step and destination, whoever sends (another work's: this run's own count is its frame's `max`).
        // Here, beside the ledger row's insert, so two works cannot both pass. Nothing is taken and the run goes on.
        // Asked again here: a step may have come to name the Skill, or its destination, after the run started — and of
        // the address being sent to, not the frame's pattern (a broad one that only meets this step's is not all its own).
        const [path, ...query] = request.path.split('?')
        const closed = stepOnly(run, [{ method: frame.method, path, query: query.length > 0 ? query.join('?') : null, fields: JSON.parse(frame.fields) as Record<string, string> }])
        if (closed) return closed
        // The person's 「もう一度送る」 lets it go, unless something was sent since what they were told of.
        const sent = deps.sendRules?.sentBefore(member, run, target, application?.id ?? null)
        if (sent && !(resend && sent.last === resend.seen)) return refuse('conflict', W.sentBefore, { code: 'BROWSER_ALREADY_SENT' })
        // The run's promise (agent-browser.md "The run's promise"): with one, every permit carries its check and the write
        // keeps it — a bound field with another value or missing is never permitted; anything not in it yet is asked of
        // the person first (the app does it on the card). Nothing is taken either way. A run whose frames declare what a write
        // may carry (`body` / `bind`) is never permitted without one (an app that sends none is stopped, never trusted); a run
        // whose frames declare nothing of it (an AI-written plan) has nothing to check.
        const promised = promiseOf(member.companyId, run.id)
        if (!promised && r.frames(run.id).some(f => f.promise !== null)) return refuse('conflict', W.promiseRequired, { code: 'BROWSER_PROMISE_REQUIRED' })
        if (promised) {
          if (!check) return refuse('conflict', W.promiseAsk, { code: 'BROWSER_PROMISE_CHECK_MISSING' })
          const made = new Set(r.made(run.id).map(m => m.made))
          const verdict = browserPromiseVerdict({ frameIdx, frame: promiseFrameOf(frame), path: requestPath, check, promise: promised, made })
          if (verdict.kind === 'broken') return refuse('conflict', W.promiseBroken, { code: 'BROWSER_PROMISE_BROKEN', reason: verdict.reason, field: verdict.field })
          if (verdict.kind === 'ask') return refuse('conflict', W.promiseAsk, { code: 'BROWSER_PROMISE_ASK', fields: verdict.fields, targets: verdict.targets, values: verdict.values })
        }
        const passed = gate(member, run.host, deviceKey, run)
        const refused: Refusal | null = !passed.ok ? passed : sameSource(member, run, skillNow)
        if (refused) {
          // The gate closed (stop, level, setting, PC, approval): for good in this run — its frames vanish.
          endRun(member.companyId, run, String(refused.body.code ?? 'refused'), now)
          return refused
        }
        // `MayPermit(k)` of an application (RequestLife.tla): in order, once, the pressed part, the final page after a matching
        // read-back; a run sending an application permits nothing else. Nothing is taken when refused.
        const pageRefused = requests.pagePermitRefusal(member.companyId, run, application)
        if (pageRefused) return pageRefused
        if (!r.takeUnit(run.id, frameIdx)) return refuse('conflict', W.usedUp, { code: 'BROWSER_FRAME_USED_UP' })
        const seq = writes.length + 1
        r.insertWrite(run.id, { seq, frameIdx, state: 'permitted', permittedAt: iso(now), permittedMonoMs: monotonic.monoMs(), permittedBoot: monotonic.bootId })
        r.insertLedger({ runId: run.id, seq, userId: run.userId, host: run.host, account: ledgerAccountOf(run.userId), target }, iso(now))
        // `Grant`: the press is used up by this permit, in the same transaction (one press, one write).
        if (press && !r.setPressState(run.id, press.seq, 'pressed', 'used', { usedWrite: seq })) throw new Error('a press moved during its permit')
        if (application) requests.pagePermitted(member.companyId, run.id, seq, application)
        return ok({ write: seq, frame: frameIdx, permittedAt: iso(now), validMs: BROWSER_FRAME_TIMES.permit })
      })
    },

    /**
     * `Register` (PressLife.tla) — POST /browser-frame-runs/:runId/presses { frame, fingerprint } with this PC's key header: a
     * write the window holds for a `confirm: person` frame, registered for the person's press. Answers its number and the
     * one-time `pressToken` (only here; the server keeps its sha256). A new one retires the run's older ones not used yet
     * (the card shows the latest only). The run must be open and its gate (and Skill) still allow writing; nothing else moves.
     */
    async registerPress(member: Member, runId: string, body: unknown, deviceKey?: string): Promise<Outcome<BrowserFramePressRegistered>> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      if (!isMap(body) || !keysWithin(body, ['frame', 'fingerprint', 'resend']) || !Number.isSafeInteger(body.frame) || (body.frame as number) < 1) return bad()
      if (typeof body.fingerprint !== 'string' || !BROWSER_PRESS_FINGERPRINT_RE.test(body.fingerprint)) return bad()
      // `resend: { request }`: the person is to be asked to send, once more, what another work already sent.
      const resend = own(body, 'resend') ? body.resend : null
      const again = own(body, 'resend') && isMap(resend) && keysWithin(resend, ['request']) ? requestOf(resend.request) : null
      if (own(body, 'resend') && !again) return bad()
      const frameIdx = body.frame as number
      const fingerprint = body.fingerprint
      const skillNow = found.source === 'skill' ? await deps.skills.approvedFrames(member, found.skill as string) : null
      return transactions.run((): Outcome<BrowserFramePressRegistered> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        const run = settle(member.companyId, found, now)
        // A run under test has no press (nothing is sent; its table refuses the row too).
        if (r.isTrial(run.id)) return refuse('conflict', W.trial, { code: 'BROWSER_RUN_TRIAL' })
        if (run.state === 'waiting') return refuse('conflict', W.notApproved, { code: 'BROWSER_RUN_NOT_APPROVED' })
        if (run.state === 'locked') return refuse('conflict', W.afterUnknown, { code: 'BROWSER_RUN_AFTER_UNKNOWN' })
        if (run.state === 'ended') return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
        const frame = r.frames(run.id).find(f => f.idx === frameIdx)
        if (!frame) return bad()
        // Any frame's write may be sent again by the person's press; otherwise only a `confirm: person` one is pressed.
        if (!again && frame.confirm !== 'person') return refuse('conflict', W.pressNotPerson, { code: 'BROWSER_PRESS_NOT_PERSON' })
        if (frame.used >= frame.max) return refuse('conflict', W.usedUp, { code: 'BROWSER_FRAME_USED_UP' })
        const passed = gate(member, run.host, deviceKey, run)
        const refused: Refusal | null = !passed.ok ? passed : sameSource(member, run, skillNow)
        if (refused) { endRun(member.companyId, run, String(refused.body.code ?? 'refused'), now); return refused }
        // Already sent: said before the person is shown a button, where the whole destination is declared (the permit decides).
        if (!again && !frame.path.includes('{') && (frame.query === null || !browserSkillQueryHasPlaceholder(frame.query))) {
          const declared = targetOf({ method: frame.method, path: frame.query === null ? frame.path : `${frame.path}?${frame.query}`, fields: JSON.parse(frame.fields) as Record<string, string> })
          if (deps.sendRules?.sentBefore(member, run, declared, null)) return refuse('conflict', W.sentBefore, { code: 'BROWSER_ALREADY_SENT' })
        }
        // Sending again: for the very destination of this request, only when it really was sent, and never past a write
        // in doubt (the person answers that one first).
        let told: { target: string; sent: SentBefore } | null = null
        if (again) {
          if (browserFrameMismatch({ method: frame.method, path: frame.path, query: frame.query, max: frame.max, fields: JSON.parse(frame.fields) as Record<string, string> }, again, madeIds(r.made(run.id)))) return bad()
          const target = targetOf(again)
          if (r.ledgerDoubts(run.host, ledgerAccountOf(run.userId), target, run.id).some(d => d.target === target)) return refuse('conflict', W.inDoubt, { code: 'BROWSER_WRITE_IN_DOUBT' })
          const sent = deps.sendRules?.sentBefore(member, run, target, null) ?? null
          if (!sent) return refuse('conflict', W.resendNotNeeded, { code: 'BROWSER_RESEND_NOT_NEEDED' })
          told = { target, sent }
        }
        const all = r.presses(run.id)
        for (const p of all) if (p.state === 'waiting' || p.state === 'pressed') r.setPressState(run.id, p.seq, p.state, 'gone')
        const pressToken = ids.newToken()
        const seq = all.length + 1
        const expiresAt = iso(now + BROWSER_PRESS_HOLD_MS)
        r.insertPress(run.id, {
          seq, frameIdx, fingerprint, pressTokenHash: tokenDigest.digest(pressToken), state: 'waiting', registeredAt: iso(now), expiresAt,
          registeredMonoMs: monotonic.monoMs(), registeredBoot: monotonic.bootId, pressedBy: null, pressedAt: null, usedWrite: null,
        })
        if (!told) return ok({ press: seq, pressToken, expiresAt })
        r.insertResendPress(run.id, seq, { target: told.target, seen: told.sent.last })
        return ok({ press: seq, pressToken, expiresAt, resend: { at: told.sent.at, by: deps.asks?.nameOf(member.companyId, told.sent.userId) ?? null, unsure: told.sent.unsure, later: told.sent.later, count: told.sent.count } })
      })
    },

    /**
     * `PersonPresses` (PressLife.tla) — POST /browser-frame-runs/:runId/presses/:press/press { pressToken, fingerprint }
     * with this PC's key header: the person's ［申請する］ on the card. Only the run's own member (another's run: not
     * found), from the run's PC, with the one-time value of that registration, for the run's latest confirmation, within its
     * time, with the same fingerprint, while the gate still allows writing. Pressing again is the same answer (once
     * pressed, it stays pressed until used). Never reachable with the AI's pass (not in `AI_ROUTES`).
     */
    async press(member: Member, runId: string, pressId: string, body: unknown, deviceKey?: string): Promise<Outcome<BrowserFramePressed>> {
      const found = ownRun(member, runId)
      if (!found || !PRESS_SEQ_RE.test(pressId)) return missing()
      if (!isMap(body) || !keysWithin(body, ['pressToken', 'fingerprint'])) return bad()
      if (typeof body.pressToken !== 'string' || !TOKEN_RE.test(body.pressToken)) return bad()
      if (typeof body.fingerprint !== 'string' || !BROWSER_PRESS_FINGERPRINT_RE.test(body.fingerprint)) return bad()
      const seq = Number(pressId)
      const tokenHash = tokenDigest.digest(body.pressToken)
      const fingerprint = body.fingerprint
      const skillNow = found.source === 'skill' ? await deps.skills.approvedFrames(member, found.skill as string) : null
      return transactions.run((): Outcome<BrowserFramePressed> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        const run = settle(member.companyId, found, now)
        if (r.isTrial(run.id)) return refuse('conflict', W.trial, { code: 'BROWSER_RUN_TRIAL' })
        if (run.state === 'waiting') return refuse('conflict', W.notApproved, { code: 'BROWSER_RUN_NOT_APPROVED' })
        if (run.state === 'locked') return refuse('conflict', W.afterUnknown, { code: 'BROWSER_RUN_AFTER_UNKNOWN' })
        if (run.state === 'ended') return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
        const target = r.presses(run.id).find(p => p.seq === seq)
        if (!target) return missing()
        if (target.pressTokenHash !== tokenHash) return refuse('forbidden', W.pressRefused, { code: 'BROWSER_PRESS_REFUSED' })
        const checked = pressCheck(member.companyId, run.id, seq, fingerprint, 'press')
        if (!checked.ok) return checked
        const passed = gate(member, run.host, deviceKey, run)
        const refused: Refusal | null = !passed.ok ? passed : sameSource(member, run, skillNow)
        // The gate closed (stop, level, setting, PC, approval): for good in this run, as at register and permit.
        if (refused) { endRun(member.companyId, run, String(refused.body.code ?? 'refused'), now); return refused }
        if (checked.value.state === 'waiting' && !r.setPressState(run.id, seq, 'waiting', 'pressed', { pressedBy: member.userId, pressedAt: iso(now) })) {
          return refuse('conflict', W.pressReplaced, { code: 'BROWSER_PRESS_REPLACED' })
        }
        return ok({ press: seq, expiresAt: checked.value.expiresAt })
      })
    },

    /**
     * `ServerGetsReport` — POST /browser-frame-runs/:runId/report { write, result: done | not_sent | unknown, reason?,
     * created? }: judged after the time-outs. Not gated by the stop or the levels (they never keep a write from settling), but a sure
     * answer — `done` or `not_sent` — counts only from **the run's own PC** (its key header; independent review of ⑤a):
     * from anywhere else it is refused and the write settles as unknown at its time-out. `unknown` is taken from any
     * session of the member (it only makes the run stricter). `created` (only with `done`, only for a frame another frame's
     * `{made:<n>}` refers to, else 400): the id the site's answer named, kept with the write moving to `done` — the same
     * report again is `same` only with the same id.
     */
    report(member: Member, runId: string, body: unknown, deviceKey?: string): Outcome<BrowserFrameReportAnswer> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      if (!isMap(body) || !keysWithin(body, ['write', 'result', 'reason', 'created', 'checked']) || !Number.isSafeInteger(body.write) || (body.write as number) < 1
        || !(RESULTS as readonly unknown[]).includes(body.result) || (body.reason !== undefined && typeof body.reason !== 'string')) return bad()
      if (body.created !== undefined && (body.result !== 'done' || typeof body.created !== 'string' || !MADE_RE.test(body.created))) return bad()
      // `checked`: a refused write the app read again and found unchanged (agent-browser.md "Sent is not done").
      if (body.checked !== undefined && (body.result !== 'refused' || body.checked !== 'unchanged')) return bad()
      const checked = body.checked === 'unchanged'
      const seq = body.write as number
      const result = body.result as BrowserFrameWriteResult
      const created = body.created as string | undefined
      // Only a word of the one list is kept (never a page's text).
      const reason = typeof body.reason === 'string' && (BROWSER_REPORT_REASONS as readonly string[]).includes(body.reason) ? body.reason : null
      if (result !== 'unknown') {
        const pc = deps.devices.check(member, deviceKey, null)
        if (!pc.ok) return pc
        if (pc.value.deviceId !== found.deviceId) return refuse('conflict', BROWSER_DEVICE_WORDS.refusals.BROWSER_DEVICE_ELSEWHERE, { code: 'BROWSER_DEVICE_ELSEWHERE' })
      }
      return transactions.run((): Outcome<BrowserFrameReportAnswer> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        const run = settle(member.companyId, found, now)
        const w = r.writes(run.id).find(x => x.seq === seq)
        if (!w) return refuse('not-found', W.writeNotFound, { code: 'BROWSER_FRAME_WRITE_NOT_FOUND' })
        const answer = (outcome: BrowserFrameReportAnswer['outcome']) => ok({ outcome, run: view(member.companyId, r.run(run.id) as FrameRunRow) })
        // An id any done write's answer named (a plain token): a `{made:<n>}` frame fits only its maker's, and the run's
        // promise counts every one as a target this run made (agent-browser.md "The run's promise").
        if (w.state === 'permitted') {
          if (!r.setWriteState(run.id, seq, 'permitted', result, { settledAt: iso(now), reason })) throw new Error('browser frames: a write moved inside its transaction')
          if (created !== undefined) r.insertMade(run.id, { seq, frameIdx: w.frameIdx, made: created }, iso(now))
          if (checked) r.insertRefusalCheck(run.id, seq, iso(now))
          // `unknown`: nothing more is sent in this run (the run locks; an ended run stays ended). `refused` (the site said
          // no): the run goes on; the unit stays used, and trying again is a new write with its own permit.
          if (result === 'unknown') r.setRunState(run.id, 'open', 'locked', {})
          requests.pageReported(member.companyId, run.id, seq, result, checked)
          if ((r.run(run.id) as FrameRunRow).state === 'ended') requests.runEnded(member.companyId, run.id)
          return answer('applied')
        }
        if (w.state === result || (w.state === 'verified' && result === 'done')) {
          // The same done again (its answer lost on the way back) only with what it made then; another id is not the same.
          const kept = r.made(run.id).find(m => m.seq === seq)?.made
          if (result === 'done' && w.state === 'done' && created !== kept) {
            return refuse('conflict', W.reportConflict, { code: 'BROWSER_REPORT_CONFLICT' })
          }
          // The same refusal again, now read again and found unchanged (its first report's answer lost): kept once.
          if (checked && w.state === 'refused' && !r.confirms(run.id).some(c => c.seq === seq)) {
            r.insertRefusalCheck(run.id, seq, iso(now))
            requests.pageSettled(member.companyId, run.id, seq, false, 'site')
          }
          return answer('same')
        }
        // Once the person answered about it, no report changes it. One that agrees is kept as it was; one that contradicts
        // the answer (done after されていなかった, refused / not sent after 済んでいた) is refused and noted — ids and words only.
        const answered = r.confirms(run.id).find(c => c.seq === seq)
        if (answered) {
          const contradicts = answered.answer === 'not_done' ? result === 'done' : result === 'refused' || result === 'not_sent'
          if (!contradicts) return answer('recorded')
          ;(deps.log ?? safeLog).warn('browser-frames', 'a write\'s report contradicts the person\'s answer; kept as answered', { run: logId(run.id), write: seq, report: logCode(result), answer: logCode(answered.answer) })
          return refuse('conflict', W.reportConflict, { code: 'BROWSER_REPORT_CONFLICT' })
        }
        if (w.state === 'unknown' && (result === 'done' || result === 'refused')) {
          // Late and sure: the site's answer came after all; the run stays locked (never runs on after an unknown). A
          // `created` with it is not kept: nothing more is permitted in this run anyway.
          r.setWriteState(run.id, seq, 'unknown', result, { settledAt: iso(now), reason })
          // A late refusal ends the doubt only once the app read it again and found it unchanged ("Sent is not done").
          if (checked && result === 'refused') r.insertRefusalCheck(run.id, seq, iso(now))
          if (checked || result === 'done') requests.pageSettled(member.companyId, run.id, seq, result === 'done', 'site')
          return answer('applied')
        }
        // `not_sent` after `unknown`: it may have been sent all the same — kept as it was.
        if (w.state === 'unknown' && result === 'not_sent') return answer('recorded')
        return refuse('conflict', W.reportConflict, { code: 'BROWSER_REPORT_CONFLICT' })
      })
    },

    /**
     * `PersonConfirms` — POST /browser-frame-runs/:runId/confirm { write, answer: done | not_done } with this PC's key
     * header (agent-browser.md "Recovering from a failed write"): the person's answer about a write in doubt, from the
     * card. The member's own run, from any of **their registered PCs** (the one that sent may be gone or broken; a sure
     * report stays bound to the run's own PC) — and only for an `unknown` write, only past
     * its permit + 5 s + 30 s on both clocks (it may still be on its way before), once (another answer after it:
     * `BROWSER_FRAME_CONFIRMED`; the same answer again — a lost answer of ours — is answered as kept, nothing written). Kept
     * with who and when; it **never moves the write or the run**: a locked run stays locked whatever the answer, and
     * nothing is sent again (「されていなかった」: the person asks again in the chat — a new run).
     */
    confirm(member: Member, runId: string, body: unknown, deviceKey?: string): Outcome<BrowserFrameRunView> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      if (!isMap(body) || Object.keys(body).length !== 2 || !Number.isSafeInteger(body.write) || (body.write as number) < 1
        || !(CONFIRM_ANSWERS as readonly unknown[]).includes(body.answer)) return bad()
      const pc = deps.devices.check(member, deviceKey, null)
      if (!pc.ok) return pc
      const seq = body.write as number
      const given = body.answer as BrowserFrameConfirmAnswer
      return transactions.run((): Outcome<BrowserFrameRunView> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        const run = settle(member.companyId, found, now)
        const w = r.writes(run.id).find(x => x.seq === seq)
        if (!w) return refuse('not-found', W.writeNotFound, { code: 'BROWSER_FRAME_WRITE_NOT_FOUND' })
        // Once: the same answer again (its first answer lost on the way back) is answered as kept; another one is refused.
        const before = r.confirms(run.id).find(c => c.seq === seq)
        if (before) return before.answer === given ? ok(view(member.companyId, run)) : refuse('conflict', W.confirmDone, { code: 'BROWSER_FRAME_CONFIRMED' })
        // An unknown write, or a refused one nobody read again and found unchanged (agent-browser.md "Sent is not done").
        if (w.state !== 'unknown' && !(w.state === 'refused' && !r.refusalChecks(run.id).includes(seq))) {
          return refuse('conflict', W.confirmNotUnknown, { code: 'BROWSER_FRAME_NOT_UNKNOWN' })
        }
        if (!pastWindow(w, now)) return refuse('conflict', W.confirmTooEarly, { code: 'BROWSER_TOO_EARLY' })
        if (!r.insertConfirm(run.id, { seq, answer: given, confirmedBy: member.userId, confirmedAt: iso(now) })) {
          return refuse('conflict', W.confirmDone, { code: 'BROWSER_FRAME_CONFIRMED' })
        }
        requests.pageSettled(member.companyId, run.id, seq, given === 'done', 'person')
        return ok(view(member.companyId, r.run(run.id) as FrameRunRow))
      })
    },

    /**
     * `PromiseMade` — POST /browser-frame-runs/:runId/promise { values, binds, decisions } with this PC's key (agent-browser.md
     * "The run's promise"): the run's promise, once, before its first permit, while it waits for its card or is open — read
     * strictly against the run's own frames (a bind only for a field its frame binds, to a value of this promise). The same
     * promise again (its first answer lost) is answered as kept; another one → `BROWSER_PROMISE_MADE`.
     */
    promise(member: Member, runId: string, body: unknown, deviceKey?: string): Outcome<{ made: true }> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      const pc = deps.devices.check(member, deviceKey, null)
      if (!pc.ok) return pc
      if (pc.value.deviceId !== found.deviceId) return refuse('conflict', BROWSER_DEVICE_WORDS.refusals.BROWSER_DEVICE_ELSEWHERE, { code: 'BROWSER_DEVICE_ELSEWHERE' })
      return transactions.run((): Outcome<{ made: true }> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        const run = settle(member.companyId, found, now)
        const input = readBrowserRunPromise(body, r.frames(run.id).map(promiseFrameOf))
        if (!input) return bad()
        const content = canonicalJson(input)
        const before = r.promise(run.id)
        if (before !== null) return before === content ? ok({ made: true }) : refuse('conflict', W.promiseMade, { code: 'BROWSER_PROMISE_MADE' })
        if (run.state !== 'waiting' && run.state !== 'open') return refuse('conflict', W.ended, { code: run.state === 'locked' ? 'BROWSER_RUN_AFTER_UNKNOWN' : 'BROWSER_RUN_ENDED' })
        if (r.writes(run.id).length > 0) return refuse('conflict', W.promiseLate, { code: 'BROWSER_PROMISE_TOO_LATE' })
        if (!r.insertPromise(run.id, content, iso(now))) return refuse('conflict', W.promiseMade, { code: 'BROWSER_PROMISE_MADE' })
        return ok({ made: true })
      })
    },

    /**
     * `PersonAdds` — POST /browser-frame-runs/:runId/promise-add { frame, fields, targets, binds } with this PC's key: the
     * person's 「書いてよい」 on the card for one held write, adding exactly what the card showed — fields allowed on that frame,
     * targets (digests of path segments), values for bound fields that had none (an addition never changes a promised value).
     * Only an open run with a promise, at most `BROWSER_PROMISE_LIMITS.additions` times. The AI's tools never reach it (main's
     * card only).
     */
    promiseAdd(member: Member, runId: string, body: unknown, deviceKey?: string): Outcome<{ added: number }> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      const pc = deps.devices.check(member, deviceKey, null)
      if (!pc.ok) return pc
      if (pc.value.deviceId !== found.deviceId) return refuse('conflict', BROWSER_DEVICE_WORDS.refusals.BROWSER_DEVICE_ELSEWHERE, { code: 'BROWSER_DEVICE_ELSEWHERE' })
      return transactions.run((): Outcome<{ added: number }> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        const run = settle(member.companyId, found, now)
        const add = readBrowserRunPromiseAddition(body, r.frames(run.id).map(promiseFrameOf))
        if (!add) return bad()
        if (run.state !== 'open') return refuse('conflict', run.state === 'waiting' ? W.notApproved : W.ended, { code: run.state === 'waiting' ? 'BROWSER_RUN_NOT_APPROVED' : run.state === 'locked' ? 'BROWSER_RUN_AFTER_UNKNOWN' : 'BROWSER_RUN_ENDED' })
        if (r.promise(run.id) === null) return refuse('conflict', W.promiseMissing, { code: 'BROWSER_PROMISE_MISSING' })
        const adds = r.promiseAdds(run.id)
        if (adds.length >= BROWSER_PROMISE_LIMITS.additions) return refuse('conflict', W.promiseFull, { code: 'BROWSER_PROMISE_FULL' })
        r.insertPromiseAdd(run.id, adds.length + 1, canonicalJson(add), member.userId, iso(now))
        return ok({ added: adds.length + 1 })
      })
    },

    /**
     * POST /browser-frame-runs/:runId/frame-add { method, path, fields } with this PC's key: a target the app saw the page
     * send to and stopped, in a one-off plan's open run (a page whose own program sends says nowhere else what it sends to).
     * **It lets nothing go by itself**: the frame always waits for the person (`pressedWhole`: the card shows every field and
     * the address, and the press is of those very bytes), for one write. So what they approved on the plan's card is not
     * widened. Its path is the one seen (no `{n}` / `{x}`), and a target any frame of the run fits already is refused, also
     * when used up: the same thing is not sent a second time this way. Asked again (its answer lost): the same frame.
     * A Skill's or a draft's run keeps the targets it was reviewed with. The AI's tools never reach it.
     */
    frameAdd(member: Member, runId: string, body: unknown, deviceKey?: string): Outcome<BrowserFrameRunView> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      if (!isMap(body) || !keysWithin(body, ['method', 'path', 'fields']) || typeof body.path !== 'string') return bad()
      // Of its body only `_method` (the method the site acts on): a fixed value would be one the card leaves out.
      if (own(body, 'fields') && (!isMap(body.fields) || !keysWithin(body.fields, ['_method']))) return bad()
      const parsed = browserSkillDeclarationFrom({ domain: found.host, writes: [{ ...body, max: 1 }] })
      if (!parsed.ok) return refuse('bad-request', BROWSER_SKILL_PROBLEM_WORDS[parsed.problem], { code: 'BROWSER_FRAME_BAD_PLAN' })
      const [write] = parsed.declaration.writes
      if (browserAdhocWritesProblem([write]) || browserOpenSegments(write.path).length > 0) return refuse('bad-request', W.widePlan, { code: 'BROWSER_FRAME_BAD_PLAN' })
      return transactions.run((): Outcome<BrowserFrameRunView> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        const run = settle(member.companyId, found, now)
        if (run.source !== 'adhoc' || r.draftRun(run.id) || r.isTrial(run.id)) return refuse('conflict', W.framePlanOnly, { code: 'BROWSER_FRAME_PLAN_ONLY' })
        if (run.state !== 'open') return refuse('conflict', run.state === 'waiting' ? W.notApproved : run.state === 'locked' ? W.afterUnknown : W.ended, { code: run.state === 'waiting' ? 'BROWSER_RUN_NOT_APPROVED' : run.state === 'locked' ? 'BROWSER_RUN_AFTER_UNKNOWN' : 'BROWSER_RUN_ENDED' })
        const passed = gate(member, run.host, deviceKey, run)
        if (!passed.ok) { endRun(member.companyId, run, String(passed.body.code ?? 'refused'), now); return passed }
        // Every permit of a run with such a frame needs the run's promise: without one it would stop the plan's own writes.
        if (r.promise(run.id) === null) return refuse('conflict', W.promiseMissing, { code: 'BROWSER_PROMISE_MISSING' })
        const there = r.frames(run.id)
        const same = there.find(f => f.method === write.method && f.path === write.path && f.fields === canonicalJson({ ...write.fields }) && f.confirm === 'person' && f.used < f.max)
        if (same) return ok(view(member.companyId, run))
        const made = madeIds(r.made(run.id))
        const request = { method: write.method, path: write.path, fields: { ...write.fields } }
        const actsAs = (f: { fields: string }): Record<string, string> => { const m = (JSON.parse(f.fields) as Record<string, string>)._method; return m === undefined ? {} : { _method: m } }
        if (there.some(f => browserFrameMismatch({ method: f.method, path: f.path, query: f.query, max: f.max, fields: actsAs(f) }, request, made) === null)) return refuse('conflict', W.frameThere, { code: 'BROWSER_FRAME_THERE' })
        if (there.length >= BROWSER_SKILL_LIMITS.writes) return refuse('conflict', W.framesFull, { code: 'BROWSER_FRAMES_FULL' })
        // A run started for files keeps that for a target added later; nothing else about the run gives it.
        const w = there.some(f => promiseFrameOf(f).anyFile) ? withFiles(write) : pressedWhole(write)
        r.addFrame(run.id, { idx: there.length + 1, method: w.method, path: w.path, query: w.query, fields: canonicalJson({ ...w.fields }), max: 1, promise: framePromiseColumn(w), confirm: 'person' })
        return ok(view(member.companyId, run))
      })
    },

    /** `RunEnds` — POST /browser-frame-runs/:runId/end: the run ends; its unused frames vanish. */
    end(member: Member, runId: string, body: unknown = {}): Outcome<BrowserFrameRunView> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      // A run under test may say how it stopped (`stop`, shared/core/browser-trial.ts): its result keeps it.
      if (!isMap(body) || !keysWithin(body, ['stop'])) return bad()
      if (own(body, 'stop') && !(BROWSER_TRIAL_STOPS as readonly unknown[]).includes(body.stop)) return bad()
      const stop = own(body, 'stop') ? body.stop as BrowserTrialStop : null
      return transactions.run((): Outcome<BrowserFrameRunView> => {
        const now = clock.nowMs()
        const run = settle(member.companyId, found, now)
        // How it stopped is a test's word only: a real run's end is just `ended`.
        const told = stop !== null && repo(member.companyId).isTrial(run.id) ? stop : null
        if (run.state !== 'ended') endRun(member.companyId, run, told ?? 'ended', now, told ? browserTrialStopOutcome(told) : 'stopped')
        return ok(view(member.companyId, repo(member.companyId).run(run.id) as FrameRunRow))
      })
    },

    // ── 申請の1回 (services/browser-requests.ts): the member's session only, never in AI_ROUTES ──

    /** POST /browser-requests: the app's snapshot of one application, as digests (a new version when it changed). */
    requestDraft(member: Member, body: unknown): Outcome<BrowserRequestView> {
      return transactions.run(() => requests.draft(member, body))
    },
    /** GET /browser-requests/:id */
    requestGet(member: Member, id: string): Outcome<BrowserRequestView> {
      return transactions.run(() => requests.get(member, id))
    },
    /** POST /browser-request-presses: one card for 1 to 5 applications of one origin, or a list's rest (`list`); its one-time value answered only here. */
    requestRegisterPress(member: Member, body: unknown, deviceKey?: string): Outcome<BrowserRequestPressRegistered> {
      return transactions.run(() => requests.registerPress(member, body, deviceKey))
    },
    /** POST /browser-request-presses/press: the person's ［申請する］ for all of the card's applications at once, or none. */
    requestPress(member: Member, body: unknown, deviceKey?: string): Outcome<BrowserRequestPress> {
      return transactions.run(() => requests.press(member, body, deviceKey))
    },
    /** POST /browser-requests/:id/settle: the person's answer about an application whose result is not known. */
    requestSettle(member: Member, id: string, body: unknown, deviceKey?: string): Outcome<BrowserRequestView> {
      return transactions.run(() => requests.settle(member, id, body, deviceKey))
    },

    /**
     * `Admit` — POST /browser-frame-runs/:runId/requests/:id/admit with this PC's key: this open run (its own PC, gate and
     * Skill still allowing writing) is admitted to send the application, within its press's time, once. A closed
     * gate ends the run, as at a permit.
     */
    async requestAdmit(member: Member, runId: string, id: string, deviceKey?: string): Promise<Outcome<BrowserRequestView>> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      const skillNow = found.source === 'skill' ? await deps.skills.approvedFrames(member, found.skill as string) : null
      return transactions.run((): Outcome<BrowserRequestView> => {
        const now = clock.nowMs()
        const run = settle(member.companyId, found, now)
        if (run.state === 'waiting') return refuse('conflict', W.notApproved, { code: 'BROWSER_RUN_NOT_APPROVED' })
        if (run.state === 'locked') return refuse('conflict', W.afterUnknown, { code: 'BROWSER_RUN_AFTER_UNKNOWN' })
        if (run.state === 'ended') return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
        // A run under test (a Skill's or a draft's) sends nothing, so it never takes up an application the member pressed.
        if (repo(member.companyId).isTrial(run.id)) return refuse('conflict', W.trial, { code: 'BROWSER_RUN_TRIAL' })
        const passed = gate(member, run.host, deviceKey, run)
        const refused: Refusal | null = !passed.ok ? passed : sameSource(member, run, skillNow)
        if (refused) { endRun(member.companyId, run, String(refused.body.code ?? 'refused'), now); return refused }
        return requests.admit(member, run, id, true)
      })
    },

    /** `ReadBack` — POST /browser-frame-runs/:runId/requests/:id/read-back { result }: this PC only, the run's own application. */
    requestReadBack(member: Member, runId: string, id: string, body: unknown, deviceKey?: string): Outcome<BrowserRequestView> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      const pc = deps.devices.check(member, deviceKey, null)
      if (!pc.ok) return pc
      if (pc.value.deviceId !== found.deviceId) return refuse('conflict', BROWSER_DEVICE_WORDS.refusals.BROWSER_DEVICE_ELSEWHERE, { code: 'BROWSER_DEVICE_ELSEWHERE' })
      return transactions.run(() => requests.readBack(member, settle(member.companyId, found, clock.nowMs()), id, body))
    },

    /**
     * 事前テスト — POST /browser-frame-runs/:runId/trial-check { frame, request, check? } with the PC's key header: the
     * first write of a run under test that fits one of its frames, judged **exactly as a permit would** — the run open, the
     * frame and its units, the request's shape, the write ledger, the run's promise, the gate and the Skill's approval —
     * and **never permitted**: no unit is taken, no write or ledger row is made, and the run ends with its one result. A
     * `confirm: person` frame needs no press here (nothing is sent): its result names the card's headings instead. Asked
     * again, the result already kept is answered. The app never sends a value: shapes and digests, as for a permit.
     */
    async trialCheck(member: Member, runId: string, body: unknown, deviceKey?: string): Promise<Outcome<BrowserTrialResult>> {
      const found = ownRun(member, runId)
      if (!found) return missing()
      if (!isMap(body) || !keysWithin(body, ['frame', 'request', 'check']) || !own(body, 'request') || !Number.isSafeInteger(body.frame) || (body.frame as number) < 1) return bad()
      const frameIdx = body.frame as number
      const request = requestOf(body.request)
      if (!request) return bad()
      const requestPath = request.path.split('?')[0]
      const check = own(body, 'check') ? readBrowserPermitCheck(body.check, browserPathSegments(requestPath).length) : null
      if (own(body, 'check') && !check) return bad()
      // A draft's trial is not run any more (a run from before this server): judged as nothing, ended.
      if (repo(member.companyId).runDraft(found.id)) return refuse('conflict', W.draftTrialsGone, { code: 'BROWSER_RUN_ENDED' })
      // A Skill's run is judged against its approval as read now.
      if (found.source !== 'skill') return refuse('conflict', W.notTrial, { code: 'BROWSER_RUN_NOT_TRIAL' })
      const skillNow = await deps.skills.approvedFrames(member, found.skill as string)
      return transactions.run((): Outcome<BrowserTrialResult> => {
        const now = clock.nowMs()
        const r = repo(member.companyId)
        if (!r.isTrial(found.id)) return refuse('conflict', W.notTrial, { code: 'BROWSER_RUN_NOT_TRIAL' })
        const kept = trialResultOf(member.companyId, found.id)
        if (kept) return ok(kept)
        const run = settle(member.companyId, found, now)
        // Ended without a result (an older build ended it while it ran): kept now as stopped, so the answer is never empty.
        if (run.state === 'ended') {
          if (!trialResultOf(member.companyId, run.id)) keepTrialResult(member.companyId, run, { outcome: 'stopped', code: 'ended', frame: null, card: null }, now)
          return ok(trialResultOf(member.companyId, run.id) as BrowserTrialResult)
        }
        // Waiting: the card is not answered yet.
        if (run.state === 'waiting') return refuse('conflict', W.notApproved, { code: 'BROWSER_RUN_NOT_APPROVED' })
        const frame = r.frames(run.id).find(f => f.idx === frameIdx)
        if (!frame) return bad()
        const card = frame.confirm === 'person' ? trialCardOf(promiseFrameOf(frame)) : null
        const verdict = ((): Pick<BrowserTrialResult, 'outcome' | 'code'> => {
          if (frame.used >= frame.max) return { outcome: 'refused', code: 'BROWSER_FRAME_USED_UP' }
          if (browserFrameMismatch({ method: frame.method, path: frame.path, query: frame.query, max: frame.max, fields: JSON.parse(frame.fields) as Record<string, string> }, request, madeIds(r.made(run.id)))) {
            return { outcome: 'refused', code: 'BROWSER_FRAME_MISMATCH' }
          }
          const target = targetOf(request)
          if (r.ledgerDoubts(run.host, ledgerAccountOf(run.userId), target, run.id).some(d => d.target === target)) return { outcome: 'refused', code: 'BROWSER_WRITE_IN_DOUBT' }
          if (deps.sendRules?.sentBefore(member, run, target, null)) return { outcome: 'refused', code: 'BROWSER_ALREADY_SENT' }
          const promised = promiseOf(member.companyId, run.id)
          let asks = false
          if (!promised && r.frames(run.id).some(f => f.promise !== null)) return { outcome: 'refused', code: 'BROWSER_PROMISE_REQUIRED' }
          if (promised) {
            if (!check) return { outcome: 'refused', code: 'BROWSER_PROMISE_CHECK_MISSING' }
            const v = browserPromiseVerdict({ frameIdx, frame: promiseFrameOf(frame), path: requestPath, check, promise: promised, made: new Set(r.made(run.id).map(m => m.made)) })
            if (v.kind === 'broken') return { outcome: 'refused', code: 'BROWSER_PROMISE_BROKEN' }
            asks = v.kind === 'ask'
          }
          const passed = gate(member, run.host, deviceKey, run)
          const refused = !passed.ok ? passed : sameSkill(member, run, skillNow)
          if (refused) {
            const c = String(refused.body.code ?? '')
            return { outcome: 'refused', code: TRIAL_CODE_RE.test(c) ? c : 'refused' }
          }
          return asks ? { outcome: 'would_ask', code: 'BROWSER_PROMISE_ASK' } : { outcome: 'would_permit', code: null }
        })()
        keepTrialResult(member.companyId, run, { ...verdict, frame: frameIdx, card }, now)
        r.setRunState(run.id, run.state, 'ended', { endReason: 'trial-checked', endedAt: iso(now) })
        return ok(trialResultOf(member.companyId, run.id) as BrowserTrialResult)
      })
    },

    /**
     * GET /browser-trials?skill=<path|name>: the latest results of 事前テスト for a Skill the member may use (resolved as a
     * run's start resolves it), newest first — the member's own; an owner's or an admin's: everyone's in the company.
     */
    /**
     * GET /browser-trials?draft=<id>: the latest results of the member's own trials of their own draft, newest
     * first (every version: the 0.9.x card shows only the one for the version it holds). Only the
     * member's own: anyone else's draft id answers the same empty list as one never tried. Kept after the draft goes (what
     * was tried stays told).
     */
    draftTrialResults(member: Member, draftId: unknown): Outcome<{ results: BrowserDraftTrialResult[] }> {
      if (!isBrowserSkillDraftId(draftId)) return bad()
      // No draft is tried any more (owner decision 2026-12-23), but a released app (0.9.x) reads this for its 「手順ができました」
      // card: answered as before, from the stored results (none is added now). Removed with the card's reader once the
      // app floor (`MIN_APP_VERSION`, lib/config.ts) is past 0.9.x; the stored table stays.
      return ok({ results: repo(member.companyId).draftTrialResults(draftId, member.userId, BROWSER_TRIAL_RESULTS_MAX) })
    },

    async trialResults(member: Member, skill: unknown, draft?: unknown): Promise<Outcome<{ results: BrowserTrialResult[] | BrowserDraftTrialResult[] }>> {
      // A draft's results or a Skill's: one asked at a time.
      if (draft !== undefined) return skill === undefined ? frames.draftTrialResults(member, draft) : bad()
      if (typeof skill !== 'string' || skill.length === 0 || skill.length > BROWSER_SKILL_REF_MAX) return bad()
      const which = await deps.skills.resolve(member, skill)
      if (!which.ok) return which
      // A path given outright is only spelled out by `resolve`: the folder is read now, or nothing is said (its name included).
      const read = deps.skills.readsSkill(member, which.value)
      if (!read.ok) return read
      const everyone = member.role === 'owner' || member.role === 'admin'
      return ok({ results: repo(member.companyId).trialResults(read.value, everyone ? null : member.userId, BROWSER_TRIAL_RESULTS_MAX) })
    },

    /**
     * Leaving the company (inside the removal's transaction): every run of the member ends (`left`) and a write still
     * permitted becomes `unknown` at once — it may have been sent, and nobody will report it.
     */
    memberLeft(companyId: string, userId: string): void {
      const now = clock.nowMs()
      const r = repo(companyId)
      // Ended runs too, while a write of theirs is still permitted (ended by the member, then they left: Codex review).
      for (const run of r.unsettledRunsOf(userId)) {
        for (const w of r.writes(run.id)) {
          if (w.state === 'permitted' && r.setWriteState(run.id, w.seq, 'permitted', 'unknown', { settledAt: iso(now), reason: 'context-changed' })) requests.pageReported(companyId, run.id, w.seq, 'unknown')
        }
        if (run.state !== 'ended') endRun(companyId, r.run(run.id) as FrameRunRow, 'left', now)
      }
    },

    /** POST /browser-readiness/ask: the member asks the owners and admins for their part (the end of this file). */
    async ask(member: Member, query: { host?: string; skill?: string }, deviceKey?: string): Promise<Outcome<BrowserAskView>> {
      return asks ? asks.ask(member, query, deviceKey) : refuse('unavailable', BROWSER_ASK_WORDS.failed, { code: 'BROWSER_ASK_FAILED' })
    },
    /** The inbox's text of a `browser_ask:` notice (owner / admin only; null for any other key). */
    askNoticeText(member: Member, dedupeKey: string | null): string | null {
      return asks ? asks.noticeText(member, dedupeKey) : null
    },
  }
  return frames
}

export type BrowserFrameService = ReturnType<typeof createBrowserFrameService>

// ---------------------------------------------------------------------------------------------------------------
/*
 * 「管理者に頼む」 from 「ブラウザ操作」's 準備の1枚 (UX check 12-23 build order 3b): when what is missing for a member is an
 * owner's or admin's part (`who: 'admin'`), the member asks once and every owner and admin finds it in their inbox, in
 * words that say what to do — instead of the member walking over and explaining a setting they cannot see.
 *
 * - The server reads the readiness again (`readiness`): the member never says what is missing, so nothing else can be
 *   asked for and a page or the AI cannot shape the notice's words (they come from the fixed table below).
 * - Only `who: 'admin'` conditions are asked; ready, or the member's own / the Skill maker's part, is refused.
 * - One notice per member × condition × site/Skill × day (the dedupe key): pressing twice, or two PCs, tell once a day.
 * - The text is built when read, for owners and admins only, from the key: the site's domain and the Skill's name (never
 *   a folder path), the member's name as the company knows it now.
 * - "お願いしました" is said only when the notice rows exist (written now or earlier today).
 */

export const BROWSER_ASK_NOTICE_KIND = 'browser_shape_changed'
export const BROWSER_ASK_NOTICE_PREFIX = 'browser_ask:'

/** Where in the admin console (the page names it shows). */
const BROWSER_PAGE = '管理画面の「詳しい設定 › AI の安全 › ブラウザ操作」'

/** The site as the notice can name it: asked by its domain, or as the one the Skill writes to. */
const siteOf = (a: { host: string; skill: string }) => (a.host ? `サイト「${a.host}」` : `${a.skill}が書き込むサイト`)

/** What an owner or admin is asked to do, per condition (the site / Skill / person filled in when read). */
export const ADMIN_DOES: Partial<Record<BrowserReadinessCondition, (a: { host: string; skill: string; name: string }) => string>> = {
  'company-off': () => `${BROWSER_PAGE}で、会社のブラウザ操作を「使う」にしてください。`,
  'site-not-registered': a => `${BROWSER_PAGE}のサイトの一覧に、${siteOf(a)}を足してください。`,
  'site-read-only': a => `${BROWSER_PAGE}で、${siteOf(a)}の段階を「変えてよい」にしてください。`,
  'ai-stopped': () => 'AI の動きが止められています。管理画面の「AI を止める」で、戻してよいか確かめてください。',
  'person-read-only': a => `${BROWSER_PAGE} ›「ブラウザ操作を使える人」で、${a.name}さんに${siteOf(a)}の「変えてよい」を付けてください。`,
  'skill-site-not-registered': a => `${BROWSER_PAGE}のサイトの一覧に、${siteOf({ host: '', skill: a.skill })}を足してください。`,
  'skill-not-approved': a => `${BROWSER_PAGE} ›「Skill の承認」で、${a.skill}を確かめて承認してください。`,
  'pc-waiting': a => `${BROWSER_PAGE} ›「ブラウザ操作に使う PC」で、${a.name}さんの PC を確かめて、使えるようにしてください。`,
}

export const BROWSER_ASK_WORDS = Object.freeze({
  nothing: 'いま管理者に頼むことはありません。',
  notAdmins: '足りないのは管理者の設定ではありません。上の案内のとおりに進めてください。',
  noAdmins: 'お願いできる管理者がいません。会社のオーナーに相談してください。',
  failed: '管理者へのお願いを残せませんでした。少し待ってから、もう一度押してください。',
  asked: '管理者にお願いしました。使えるようになったら、もう一度頼んでください。',
  yours: '足りないのは管理者の設定なので、あなたが管理画面で直せます。上の案内のとおりに進めてください。',
  tooMany: '今日はもう何件も管理者にお願いしています。管理者が確かめるまで、少し待ってください。',
})

/** A member's asks a day (each a different need), and how many of an admin's latest notices are looked through for them. */
const ASKS_PER_DAY = 5
const ASKS_SEEN = 300

/** What a request is about, per condition (the rest of the request is left out of its key). */
const SCOPE: Partial<Record<BrowserReadinessCondition, 'company' | 'site' | 'skill'>> = {
  'company-off': 'company', 'ai-stopped': 'company', 'pc-waiting': 'company',
  'site-not-registered': 'site', 'site-read-only': 'site', 'person-read-only': 'site',
  'skill-site-not-registered': 'skill', 'skill-not-approved': 'skill',
}

/** condition : member : site : Skill name : day : the Skill's department (last: a folder name may hold anything). */
const KEY_RE = /^browser_ask:([a-z-]+):([^:]+):([a-z0-9.-]*):([a-z0-9_-]*):(\d{4}-\d{2}-\d{2}):(.*)$/

export interface BrowserAskView { asked: true; words: string }

/** The 準備の1枚 and what it was about (the site read, the Skill's path the member can read), for `ask`'s key. */
export interface BrowserReadinessRead { view: BrowserReadinessView; host: string | undefined; skillPath: string | null }

/** Who is asked and how their inbox hears of it (composition.ts). */
export interface BrowserAskPeople {
  memberships: MembershipRepository
  /** A member's name as the company shows it (null: not a member now). */
  nameOf: (companyId: string, userId: string) => string | null
  noticesChanged?: (companyId: string, userIds: string[]) => void
}

/** Built by createBrowserFrameService (beside the readiness it reads again). */
export function createBrowserAskService(deps: BrowserAskPeople & {
  clock: Clock
  ids: IdGenerator
  companyData: CompanyDataSource
  /** The 準備の1枚 with what it was about, as the server read it (`readinessRead` above). */
  readiness: (member: Member, query: { host?: string; skill?: string }, deviceKey?: string) => Promise<Outcome<BrowserReadinessRead>>
}) {
  const today = () => deps.clock.now().slice(0, 10)

  return {
    /** POST /browser-readiness/ask: the member asks the owners and admins for what is missing on their side. */
    async ask(member: Member, query: { host?: string; skill?: string }, deviceKey?: string): Promise<Outcome<BrowserAskView>> {
      const read = await deps.readiness(member, query, deviceKey)
      if (!read.ok) return read
      const r = read.value.view
      if (r.ready) return refuse('conflict', BROWSER_ASK_WORDS.nothing, { code: 'BROWSER_ASK_NOTHING' })
      const { condition, who } = r.next
      if (who !== 'admin' || !ADMIN_DOES[condition]) return refuse('conflict', BROWSER_ASK_WORDS.notAdmins, { code: 'BROWSER_ASK_NOT_ADMINS' })
      // An owner or admin is not asking someone else: it is theirs to change (Codex review: a sole owner was told no one is there).
      if (hasFullAccess(member.role)) return refuse('conflict', BROWSER_ASK_WORDS.yours, { code: 'BROWSER_ASK_YOURS' })
      // What the request is about, as narrow as the condition and only as the server read it (never what the member typed:
      // independent review): the company's setting and this PC — nothing; a site — the site read (a Skill's own when it names
      // one); a Skill — the Skill the member can read, with its department, so two same-named Skills are two requests.
      const scope = SCOPE[condition]
      const place = scope === 'skill' && read.value.skillPath !== null ? parseBrowserSkillPath(read.value.skillPath) : null
      const host = scope === 'site' ? (read.value.host ?? '') : ''
      if ((scope === 'skill' && !place) || (scope === 'site' && !host)) return refuse('conflict', BROWSER_ASK_WORDS.notAdmins, { code: 'BROWSER_ASK_NOT_ADMINS' })
      const key = `${BROWSER_ASK_NOTICE_PREFIX}${condition}:${member.userId}:${host}:${place?.name ?? ''}:${today()}:${place?.department ?? ''}`
      const admins = deps.memberships.listByCompany(member.companyId).filter(m => hasFullAccess(m.role)).map(m => m.user_id)
      if (admins.length === 0) return refuse('conflict', BROWSER_ASK_WORDS.noAdmins, { code: 'BROWSER_ASK_NO_ADMINS' })
      const inbox = deps.companyData.forCompany(member.companyId).notifications
      // A day's asks per member are few (independent review: any unregistered domain is a new site): past the cap, none.
      const day = today()
      const todays = inbox.list(admins[0], ASKS_SEEN).filter((n) => {
        const k = n.dedupeKey && n.dedupeKey !== key ? KEY_RE.exec(n.dedupeKey) : null
        return k !== null && k[2] === member.userId && k[5] === day
      })
      if (todays.length >= ASKS_PER_DAY) return refuse('rate-limited', BROWSER_ASK_WORDS.tooMany, { code: 'BROWSER_ASK_TOO_MANY' })
      try {
        const now = deps.clock.now()
        const written = inbox.insert(admins.map(userId => ({
          id: deps.ids.newId(), userId, kind: BROWSER_ASK_NOTICE_KIND, recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
          dedupeKey: key, createdAt: now, readAt: null,
        })))
        if (written.length > 0) deps.noticesChanged?.(member.companyId, admins)
      } catch (err) {
        logError('browser-asks', 'Asking owners and admins failed', err, { company: logId(member.companyId) })
        return refuse('unavailable', BROWSER_ASK_WORDS.failed, { code: 'BROWSER_ASK_FAILED' })
      }
      return ok({ asked: true, words: BROWSER_ASK_WORDS.asked })
    },

    /** The inbox's text of a `browser_ask:` notice, built when read (owner / admin only; else not shown). */
    noticeText(reader: Member, dedupeKey: string | null): string | null {
      if (!hasFullAccess(reader.role) || !dedupeKey) return null
      const m = KEY_RE.exec(dedupeKey)
      if (!m || !(BROWSER_READINESS_CONDITIONS as readonly string[]).includes(m[1])) return null
      const does = ADMIN_DOES[m[1] as BrowserReadinessCondition]
      const name = deps.nameOf(reader.companyId, m[2])
      const department = m[6] === '' ? null : m[6]
      if (!does || name === null || (department !== null && !isValidFolderName(department))) return null
      const skill = m[4] === '' ? 'その Skill' : `${browserSkillPlaceWords(department)}の Skill「${m[4]}」`
      return `ブラウザ操作：${name}さんが、AI にサイトへ書き込んでもらえるよう、お願いしています。${does({ host: m[3], skill, name })}`
    },
  }
}
