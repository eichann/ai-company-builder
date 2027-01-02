/**
 * A business plugin's steps as work (plan C5 「プラグインの手順で AI の番を自動で
 * 進める」, `.claude/rules/plugin-steps.md`).
 *
 * - **Where a step applies**: a record of the step's `for.type` in `for.state`
 *   (contract 2, the installed version, the company switch on). `start:
 *   ai_turn` steps are the member's 「AI の番」 when they are its assignee or
 *   next actor (or cover them during an absence, `actsFor`) — what an
 *   execution run named `<pluginId>__<step>` may be claimed for
 *   (services/ai-runs.ts); `start: person` steps are a button on the card
 *   that opens a consultation (`startPerson`).
 * - **Pinned per work** (owner decision 2026-11-01 night): the step's first
 *   run for a record pins its procedure — the plugin's at the installed
 *   version + fingerprint, or, when the step is `overridable` and the company
 *   chose one of its Skills for it, that Skill by its tree id on the shared
 *   branch. Later runs of that work use the pin; it moves to a newer installed
 *   version only at that version's `upgrade.at` points (from `upgrade.from`
 *   on). The operator's stop of the pinned version (or of the installed one)
 *   stops the work: nothing pinned outlives a stop.
 * - **The ceiling**: the step's `tools` / `connector_roles` of the installed
 *   version, narrowed by the pinned version's — a company Skill never adds
 *   any, and an older pin never widens what the installed version allows.
 *
 * - **Starting by itself** (owner decisions 2026-11-06): a company may choose 「自動で始める」 for a
 *   `start: person` step (`plugin_step_settings`; the button by default). It is then the member's
 *   「AI の番」 only after a meeting of the record was read (`plugin_step_requests`, answered by the
 *   run that finishes), with the automatic ceiling: nothing that reaches outside
 *   (`automaticStepCeiling`). The declaration never changes.
 * - **The deliverable folder**: the step's folder under `<department>/.personal/` — the company's
 *   setting, else from its label — is handed to the app, which lets the step write only there.
 *
 * Read by the server, never taken from the app. Pins of open work keep their
 * versions listed for the apps (`pinnedVersions` → C2's distribution).
 */
import { createStepJobs, type StepJobDeps } from './plugin-step-jobs'
import { BROWSER_RESULT_LABELS, readBrowserResult, type BrowserResult } from '../../../shared/core/browser-result'
import { parseBrowserSkillPath } from '../../../shared/core/browser-skill'
import { siteResultBearsOut, siteWorksBearOut } from './step-site-works'
import { aiStopCovers, type AiStopPolicyLike } from '../../../shared/core/agent-stop'
import { isValidSkillName } from '../../../shared/core/names'
import { parseAiRunProcedure } from '../../../shared/core/ai-runs'
import {
  PLUGIN_CONTRACT_V2, STEP_MOVING_RESULTS, companySkillOverrideProblem, comparePluginVersions, isArrivalStep, isSettledStep, isStateStep,
  type PluginManifest, type PluginStep, type PluginStepProcedurePin, type StateStep, type StepMovingResult,
} from '../../../shared/core/plugins'
import { defaultBundleFolder } from '../../../shared/core/bundle-place'
import { MEETING_BUNDLE_LINKED_ACTION, MEETING_NO_BUNDLE_ACTION, meetingAsksBundle } from '../../../shared/core/minutes'
import { automaticStepCeiling, deliverableFolderOf, deliverableFolderProblem } from '../../../shared/core/plugin-step-runs'
import { goesOnWith } from '../../../shared/core/run-questions'
import { RECORD_ID_RE, isPersonalPath, newRecordId } from '../../../shared/core/records'
import { isGate, isSameOrAncestorPath } from '../../../shared/core/permissions'
import type { PluginStepAfterMeeting, PluginStepContinuationView, PluginStepOnRecord, PluginStepResultMove, PluginStepSkillsView, PluginStepStartView, PluginStepTurn, PluginStepView } from '../../../shared/types/plugins'
import type { LedgerEntry } from '../../../shared/core/record-ledger'
import type { AiRunRow } from '../../ports/ai-runs'
import type { Clock } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { RecordAccessRow, RecordArrivalRow, RecordRepository, RecordRow } from '../../ports/records'
import { PRESS_NEEDS_UI_APP } from '../../../shared/types/plugin-bridge'
import type { ActorInput } from '../record-engine/types'
import { requireFullAccess, type Member } from '../access'
import type { AiTurnCheck } from '../run-subjects'
import type { MailAfterSent } from '../../../shared/types/outbound-mail'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { parsePluginRunStep, runClaimedIn, stepOf } from '../plugin-operation-checks'
import { PLUGIN_NOT_FOUND, PLUGINS_FORBIDDEN } from './plugin-service-common'
import type { PluginShelf } from './plugin-shelf'
import { createStepSends } from './step-sends'
import { createStepArrivals, type InstalledArrivalStep, type StepArrivalDeps } from './step-arrivals'
import { recordReader } from '../record-access'
import { currentTypes } from '../record-index'
import { logCode, logError, logId } from '../../lib/error-log'

export const PLUGIN_STEP_NOT_FOUND = { error: 'この手順はありません', code: 'PLUGIN_STEP_NOT_FOUND' } as const
export const NOT_AT_STEP = { error: 'この記録はいま、この手順の状態ではありません', code: 'NOT_AT_STEP' } as const
import { PROCEDURE_STOPPED, PROCEDURE_UNAVAILABLE } from './procedure-refusals'
export { PROCEDURE_STOPPED, PROCEDURE_UNAVAILABLE }
export const STEP_SKILL_MISSING = {
  error: '会社のスキルが見つかりません。.claude/skills/ に置いて同期してから、もう一度ためしてください', code: 'STEP_SKILL_MISSING',
} as const
/** 4b-4 §3 ④: a set watch runs this Skill, so no business plugin step is set to run it (only one of them makes the proposal). */
export const STEP_SKILL_TAKEN_BY_JOB = {
  error: 'この Skill は自動の仕事が受け持っています。手順にこの Skill を使うには、その自動の仕事をやめてからにしてください', code: 'STEP_SKILL_TAKEN_BY_JOB',
} as const
const NOT_AI_TURN = { error: 'この記録はいま AI の番ではありません', code: 'NOT_AI_TURN' } as const
const RECORDS_DISABLED = { error: 'この会社では記録の機能が有効になっていません', code: 'RECORDS_DISABLED' } as const
const RECORD_NOT_FOUND = { error: '記録が見つかりません', code: 'RECORD_NOT_FOUND' } as const
/** Work listed per call (a member's 「AI の番」 of plugin steps). */
const TURNS_SHOWN = 500
/** How many of a record's newest runs say whether a step did its part (`handedOver`). */
const RUNS_LOOKED_AT = 20

/**
 * Whether the member's own press brought the record to its state (`PluginStepTurn.pressed`): the ledger row of that
 * move is this member's own action — ACB's own screens, or a plugin screen whose writes the door lets through only on
 * a press (`PRESS_NEEDS_UI_APP` and up: an older screen may write without one, so it never counts) — or their AI's move
 * they asked for (`askedBy`: a meeting they linked to the record). The AI by itself, the end of work on a site, another member, an outside system, a
 * sync or the server's own rules never count.
 */
export function pressedBy(member: Member, arrival: RecordArrivalRow | undefined, uiAppOf: (pluginId: string, version: string) => number | null | undefined): boolean {
  if (!arrival || arrival.actorId !== member.userId) return false
  if (arrival.actorKind === 'ai') return arrival.askedBy === member.userId
  if (arrival.actorKind !== 'human' || arrival.siteRunId !== null) return false
  return arrival.via === null || (uiAppOf(arrival.via.plugin, arrival.via.version) ?? 1) >= PRESS_NEEDS_UI_APP
}
/** What an action that takes a record of the type to a state is called, and that state, as the type stands now; null: no such action, or one that moves nothing. */
export function movingAction(records: RecordRepository, type: string, name: string): { label: string; to: string | null } | null {
  const def = currentTypes(records).get(type)?.definition
  const action = def && Object.prototype.hasOwnProperty.call(def.actions, name) ? def.actions[name] : null
  return def && action && action.to !== null ? { label: action.label, to: def.stateLabels?.[action.to] ?? null } : null
}

/** A やること put away: what it carried is not shown as made. */
const REMOVED_TASK_STATES: readonly string[] = ['cancelled', 'dismissed']
/** A やること in these states waits for nobody: no 「続きをする」. */
const CLOSED_TASK_STATES: readonly string[] = ['done', ...REMOVED_TASK_STATES]

export interface PluginStepDeps {
  companyData: CompanyDataSource
  /** The jobs' writes of a step started by `when:` (services/jobs.ts): the steps' jobs (`plugin-step-jobs.ts`) are kept here. */
  stepJobWrites: StepJobDeps['jobs']
  /** The company's members now (plugin-step-jobs.ts: who may be chosen, a step's `runs_as` suggestion). */
  membersOf?: StepJobDeps['membersOf']
  clock: Clock
  shelf: Pick<PluginShelf, 'find' | 'isStopped' | 'stoppedNow' | 'refreshStops'>
  /** The tree id of the company Skill `name` on the shared branch (lib/skill-trees.ts), or null. */
  skillTree: (companyId: string, name: string) => Promise<string | null>
  /** Absentees a member stands in for today (services/absences.ts). */
  actsFor: (companyId: string, userId: string) => string[]
  /**
   * The company Skills a scheduled job takes over now (4b-4 §3 ④: Skill name → the job; composition binds the set watches',
   * `job-set-watch.ts` `skillsTakenBySetWatches`). A step whose Skill is one of them is never chosen, switched to start by
   * itself, asked or claimed. Absent: none.
   */
  skillsTakenOver?: (companyId: string) => ReadonlyMap<string, string>
  /**
   * 「画面に出す物」 (owner decision 2026-12-17, F20): a step run by itself for `userId` (`<pluginId>__<step>`) does not run while
   * their やること is off — unless the company marked the step as required (record-switch-work.ts `stops`). Never listed,
   * never claimed for them; a person's own start (［ボタン］, 「続きをする」) is theirs and unchanged. Absent: never stopped.
   */
  switchStops?: (companyId: string, userId: string, stepKey: string) => boolean
  /** Whether the step's run on a record waits, whom it waited for and what it goes on from (services/run-waits.ts). Absent: it never does. */
  standing?: (companyId: string, recordId: string, runStep: string) => { waiting: boolean; waitedFor: string | null; goesOnFrom: string | null }
  /** The record engine's action (its `who`, `mayAct`, compare-and-set): how a meeting read moves its まとまり. */
  act?: (member: Member, actor: ActorInput, recordId: string, action: string, body: unknown) => Promise<Outcome<unknown>>
  /** Whether that action would pass now, nothing written (the engine's `planAct`): nobody is told to press what would refuse them. */
  wouldAct?: (member: Member, actor: ActorInput, recordId: string, action: string, body: unknown) => Promise<boolean>
  /** What a run and the runs it corrects prepared (prepared-press.ts `createRunCorrections`): the mail whose going out moves a record (`sentMove`). Absent: none does. */
  prepared?: { chainOf: (companyId: string, runId: string) => string[]; heldBy: (companyId: string, runId: string) => ReadonlyArray<{ kind: 'approval' | 'mail'; id: string }> }
  /** The member as they are now (role included), null once they left: whose move the clock makes again (`startLate`). */
  memberOf?: (companyId: string, userId: string) => Member | null
  /** The emergency stop in force for the member (`agentStops.policyFor`): while it covers an unattended run, the clock begins and tells nothing. */
  aiStops?: (member: Member) => AiStopPolicyLike
  /** The steps started by what arrives from outside (`when: { outside }`, step-arrivals.ts): how one runs, for whom, and who is told. */
  arrivals: Pick<StepArrivalDeps, 'ids' | 'transactions' | 'oneStepFrom' | 'readByAllReaders' | 'readersOf' | 'runsByItself' | 'claimRun' | 'goesOnFrom' | 'questionOver' | 'tell' | 'ourNumber' | 'readMail' | 'sentWords' | 'appTakesReplies' | 'drafted'>
  /** What a step's `opens_on` needs. Absent: nothing opens by itself. */
  opening?: {
    /** The record engine's create (its `create_who`, places and audiences) under the id given; an id already taken makes nothing. */
    create: (member: Member, actor: ActorInput, body: unknown, chosen: { id: string; alone: true }) => Outcome<unknown>
    /** The record engine's 「見せる」: an owner-only record placed in a folder, with its type's readers, in one transaction. */
    share: (member: Member, actor: ActorInput, recordId: string, body: unknown) => Outcome<unknown>
    sha256: (text: string) => string
    /** The folders the plugin's records are put in now (its mapping's `visible_to_folder`). */
    foldersOf: (companyId: string, pluginId: string) => string[]
  }
}

/** An AI's call as `callOf` tells it. */
export interface StepCall { asked: boolean; inRun: boolean; unpressed: boolean }
/** What a member pressed: the run it came of, else the record it names and whose operation it is. */
export interface StepPress { runId: string | null; pluginId?: string; recordId?: string | null }

/**
 * The meeting's changes after which its まとまり moves: its reading finished, or a まとまり linked to
 * a meeting already read without one (the minutes service tells only that first link; the meeting
 * stays read, minutes.md "A まとまり chosen later").
 */
const MEETING_READ_ACTIONS: readonly string[] = ['finish_reading', MEETING_BUNDLE_LINKED_ACTION]

/** What the record's history says of a move a mail's going out made (`on_sent`). */
const SENT_MOVE_NOTE = 'メールを送ったので進めました'

/** What it says of a move the end of work on a site made (`on_result`). */
const resultMoveNote = (result: StepMovingResult, host: string) => `サイト（${host}）での作業の結果「${BROWSER_RESULT_LABELS[result]}」で進みました`

/** Older than this, what did not begin is no longer offered: the まとまり has gone on by hand. */
const NOT_STARTED_DAYS = 14
/** How long after the meeting the clock begins what did not (`startLate`): from when, until when, and when it tells the person instead. */
export const START_LATE = Object.freeze({ fromMs: 2 * 60_000, untilMs: 24 * 3_600_000, tellMs: 30 * 60_000 })

/** The history of an install that may change which steps there are (services/plugins/plugins.ts). */
const WAY_CHANGES: readonly string[] = ['install', 'change', 'enable', 'disable']

/** Whom to tell that what follows a meeting has not begun, and the meeting's entry (read, or linked) it is about. */
export interface LateStart { userId: string; meetingId: string; version: number }

interface InstalledStep {
  manifest: PluginManifest
  version: string
  fingerprint: string
  step: PluginStep
}

/** The step's ceiling: the installed declaration, narrowed by the pinned one (never widened). */
function narrowed(installed: PluginStep, pinned: PluginStep | null): PluginStep {
  if (!pinned) return installed
  // What both allow; a version that does not say allows its own type's actions and any create (`stepRunMayWrite`).
  const both = (a: string[], b: PluginStep) => a.filter(n => (b.actions ? b.actions.includes(n) : b.for !== undefined && n.startsWith(`${b.for.type}.`)))
  const actions = installed.actions ? both(installed.actions, pinned) : pinned.actions ? both(pinned.actions, installed) : undefined
  const creates = installed.creates && pinned.creates ? installed.creates.filter(t => pinned.creates?.includes(t)) : installed.creates ?? pinned.creates
  return {
    ...pinned,
    tools: installed.tools.filter(t => pinned.tools.includes(t)),
    connectorRoles: installed.connectorRoles.filter(r => pinned.connectorRoles.includes(r)),
    // A 業務の関数 both name (a version that names none allows none).
    computes: (installed.computes ?? []).filter(c => pinned.computes?.includes(c)),
    programs: (installed.programs ?? []).filter(c => pinned.programs?.includes(c)),
    ...(actions ? { actions } : {}), ...(creates ? { creates } : {}),
  }
}

const parseFields = (raw: string | undefined): Record<string, unknown> => {
  try { return raw ? JSON.parse(raw) as Record<string, unknown> : {} } catch { return {} }
}

export function createPluginStepService(deps: PluginStepDeps) {
  const { companyData, clock, shelf } = deps
  /** A step started by `when:` as its one scheduled job: its person, its sync with what is installed (plugin-step-jobs.ts). */
  const stepJobs = createStepJobs({ companyData, shelf, jobs: deps.stepJobWrites, membersOf: deps.membersOf })
  const repo = (companyId: string) => companyData.forCompany(companyId).pluginSteps

  /** The installed, switched-on contract-2 business plugin's step, or null. */
  function installedStep(companyId: string, pluginId: string, stepName: string): InstalledStep | null {
    if (typeof pluginId !== 'string' || pluginId.length > 40 || typeof stepName !== 'string' || stepName.length > 40) return null
    const install = companyData.forCompany(companyId).plugins.install(pluginId)
    if (!install?.enabled) return null
    const found = shelf.find(companyId, pluginId, install.version)
    const m = found?.pkg.manifest
    if (!found || !m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2 || found.fingerprint !== install.fingerprint) return null
    const step = stepOf(m, stepName)
    return step ? { manifest: m, version: install.version, fingerprint: found.fingerprint, step } : null
  }

  /** Of these, the records the member may read now. */
  function rowsRead(member: Member, recordIds: readonly string[]): RecordRow[] {
    const handle = companyData.forCompany(member.companyId)
    const reader = recordReader(member, handle.scopes.listWithRules())
    return handle.records.byIds([...recordIds]).filter(r => r.removedAt === null && reader.record(r))
  }

  /** A record the member may read, with its state now; null when not (unreadable = missing). */
  function readable(member: Member, recordId: string): { row: RecordRow; state: string; fields: Record<string, unknown>; version: number } | null {
    if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return null
    const handle = companyData.forCompany(member.companyId)
    const [row] = rowsRead(member, [recordId])
    if (!row) return null
    const s = handle.records.states([recordId])[0]
    return { row, state: s?.state ?? '', fields: parseFields(s?.fields), version: s?.version ?? 0 }
  }

  /** Whether the member may read every one of these now: `readable`, asked of many at once. */
  function readsAll(member: Member, recordIds: readonly string[]): boolean {
    const ids = [...new Set(recordIds)]
    return ids.every(id => RECORD_ID_RE.test(id)) && rowsRead(member, ids).length === ids.length
  }

  /** The company's setting of a step (absent: the button, the folder from the label). */
  const settingOf = (companyId: string, pluginId: string, name: string) =>
    repo(companyId).stepSettings(pluginId)[name] ?? { autoStart: false, deliverableFolder: null }
  /** A `start: person` step the company starts by itself. */
  const startsByItself = (companyId: string, pluginId: string, name: string, step: PluginStep) =>
    step.start === 'person' && settingOf(companyId, pluginId, name).autoStart

  /**
   * 「続きをする」 (owner decision 2026-11-06, option B): the newest open やること linked to the record
   * (or the やること itself) that carries a preparation and was **made by a run** of a business
   * plugin's `start: person` step on that record — only an automatic run makes one (a person's
   * consultation has no run). Marked by what is already kept: the task's first ledger entry's
   * `runId` and that run's step. Offered only while the record is at the step's state, the step
   * installed and the member may read both.
   */
  function continuationOf(member: Member, rec: { row: RecordRow; state: string; fields: Record<string, unknown> }): PluginStepContinuationView | null {
    const handle = companyData.forCompany(member.companyId)
    const isTask = rec.row.type === 'task'
    const bundleId = isTask
      ? handle.records.linksFrom([rec.row.id]).find(l => l.name === 'bundle' && l.targetId !== null)?.targetId ?? null
      : rec.row.id
    if (!bundleId) return null
    const bundle = isTask ? readable(member, bundleId) : rec
    if (!bundle) return null
    const taskIds = isTask ? [rec.row.id] : handle.records.linksTo([bundleId]).filter(l => l.name === 'bundle').map(l => l.sourceId)
    const found: Array<{ view: PluginStepContinuationView; at: string }> = []
    for (const taskId of [...new Set(taskIds)].slice(0, 200)) {
      const task = taskId === rec.row.id ? rec : readable(member, taskId)
      if (!task || task.row.type !== 'task' || CLOSED_TASK_STATES.includes(task.state)) continue
      const prep = task.fields.prep_summary
      if (typeof prep !== 'string' || prep.trim() === '') continue
      const runId = handle.records.ledger(taskId)[0]?.runId
      const run = runId ? handle.aiRuns.byId(runId) : null
      const bound = run ? parsePluginRunStep(run.step) : null
      if (!run || !bound || run.subject.kind !== 'record' || run.subject.id !== bundleId) continue
      const inst = installedStep(member.companyId, bound.pluginId, bound.step)
      if (!inst || inst.step.start !== 'person' || !atStep(bundle, inst.step)) continue
      found.push({ view: { recordId: bundleId, pluginId: bound.pluginId, step: bound.step, label: inst.step.label, taskId }, at: task.row.updatedAt })
    }
    found.sort((a, b) => b.at.localeCompare(a.at))
    return found[0]?.view ?? null
  }

  /**
   * The job that takes over the Skill a step runs on a work (4b-4 §3 ④), or null: the work's pin when it has one (a Skill pin,
   * whenever it was made — an older version pinned before the job, a step switched on again later), else what its first run
   * would pin, the company's setting now (any name it holds: the safe side). A plugin's own procedure is never taken over.
   */
  function takenBy(companyId: string, recordId: string | null, pluginId: string, name: string,
    taken: ReadonlyMap<string, string> | undefined = deps.skillsTakenOver?.(companyId)): string | null {
    if (!taken || taken.size === 0) return null
    const r = repo(companyId)
    const pin = recordId ? r.pin(recordId, pluginId, name)?.pin ?? null : null
    const skill = pin ? (pin.source === 'company_skill' ? pin.skill : null) : (r.stepSkills(pluginId)[name] ?? null)
    return skill === null ? null : taken.get(skill) ?? null
  }

  /** The app version a plugin's screens ask for, by plugin and version (`pressedBy`). */
  const uiAppIn = (companyId: string) => (pluginId: string, version: string) => shelf.find(companyId, pluginId, version)?.pkg.manifest.ui?.app
  const atStep = (rec: { row: RecordRow; state: string }, step: PluginStep) => step.for !== undefined && rec.row.type === step.for.type && rec.state === step.for.state
  /**
   * The action a step names for what ended (`on_sent`, `on_result`: `names`) for the work on a record, or null: what the
   * installed version says, when the version the work was prepared by (its pin) says the same. `stopped`: the operator
   * stopped either (`pinFor`).
   */
  function namedMove(companyId: string, recordId: string, bound: { pluginId: string; step: string }, names: (step: PluginStep) => string | undefined): { step: PluginStep; action: string; stopped: boolean } | null {
    const installed = installedStep(companyId, bound.pluginId, bound.step)
    const action = installed && names(installed.step)
    if (!installed || !action) return null
    const said = { step: installed.step, action, stopped: shelf.stoppedNow(bound.pluginId, installed.version) }
    const pin = repo(companyId).pin(recordId, bound.pluginId, bound.step)?.pin
    if (pin?.source !== 'plugin') return said
    const pinned = shelf.find(companyId, pin.pluginId, pin.version)
    const then = pinned && pinned.fingerprint === pin.fingerprint ? stepOf(pinned.pkg.manifest, bound.step) : null
    if (!then || names(then) !== said.action) return null
    return { ...said, stopped: said.stopped || shelf.stoppedNow(pin.pluginId, pin.version) }
  }
  const onSentOf = (companyId: string, recordId: string, bound: { pluginId: string; step: string }) => namedMove(companyId, recordId, bound, s => s.onSent)
  /**
   * The named action on the record as it stands, or null: it stands at the step's state since the very arrival `sameWait`
   * knows. Any move since ends it for good, a move back too, so it is taken at most once however often it is asked.
   */
  function moveStanding(member: Member, recordId: string, said: { step: PluginStep; action: string }, sameWait: (arrival: RecordArrivalRow) => boolean) {
    const { records } = companyData.forCompany(member.companyId)
    const rec = readable(member, recordId)
    const arrival = records.arrivals([recordId])[0]
    if (!rec || !atStep(rec, said.step) || !arrival || !sameWait(arrival)) return null
    const move = movingAction(records, rec.row.type, said.action)
    return move && { recordId, version: rec.version, title: rec.row.title, action: said.action, ...move }
  }
  type StandingMove = NonNullable<ReturnType<typeof moveStanding>>
  /** Take it, as the person (`note`: what the record's history says): the button they would have pressed next, with that button's rules. Never throws; not taken: why. */
  async function takeMove(member: Member, m: StandingMove & { note: string }, siteRunId: string | null = null): Promise<string | null> {
    if (!deps.act) return 'error'
    try {
      const done = await deps.act(member, { kind: 'human', ...(siteRunId ? { siteRunId } : {}) }, m.recordId, m.action, { expectedVersion: m.version, note: m.note })
      return done.ok ? null : done.kind
    } catch { return 'error' }
  }
  /**
   * The action a mail's going out runs (`on_sent`), or null — the one rule for what its card says before, what the server
   * does then, and whether the card says afterwards that the record stayed:
   * - the mail is the one mail its run prepared (never another draft of that run), and the run is finished;
   * - the version the work was prepared by names the same action, and neither it nor the installed one is stopped;
   * - the record stands at the step's state, and **came there before that run began** (a corrected set: its first run). Any
   *   move since ends it for good, a move back too, so it runs at most once however often it is asked.
   * `after`: only what the card says of a mail that went while the record stayed, so not what held the move back then (the
   * run still at work, the plugin stopped, a second mail).
   */
  function sentMove(member: Member, messageId: string, after = false) {
    const handle = companyData.forCompany(member.companyId)
    const { aiRuns, records } = handle
    const runId = records.ledger(messageId)[0]?.runId
    const run = runId ? aiRuns.byId(runId) : null
    const recordId = run && run.userId === member.userId && (after || run.state === 'done') ? aiRuns.recordOf(run) : null
    const bound = run && recordId ? parsePluginRunStep(run.step) : null
    if (!run || !recordId || !bound || !deps.prepared) return null
    const said = onSentOf(member.companyId, recordId, bound)
    if (!said || !after && said.stopped) return null
    const runs = deps.prepared.chainOf(member.companyId, run.id)
    const mails = new Set(deps.prepared.heldBy(member.companyId, run.id).filter(i => i.kind === 'mail').map(i => i.id))
    if (!mails.has(messageId) || !after && records.states([...mails]).some(s => s.recordId !== messageId && s.state !== 'discarded')) return null
    const began = aiRuns.byId(runs[runs.length - 1])?.createdAt
    const m = moveStanding(member, recordId, said, arrival => !!began && arrival.at <= began)
    return m && { ...m, note: SENT_MOVE_NOTE }
  }
  /**
   * Which wait of which step the member's work on a site with `skill` is for, or null: `recordId` is the record of the step
   * this consultation was started from, it stands there since before the consultation was, and the step uses that Skill and goes on by its result.
   * Kept with the work at its start (services/browser-frames.ts), so its end can move that record and no other.
   */
  function siteWorkFor(member: Member, conversationId: string, recordId: string, skill: string) {
    const { pluginSteps, records } = companyData.forCompany(member.companyId)
    const bound = pluginSteps.consultationStep(member.userId, conversationId)
    const step = bound && bound.recordId === recordId ? installedStep(member.companyId, bound.pluginId, bound.step)?.step : undefined
    const rec = step && readable(member, recordId)
    const arrival = records.arrivals([recordId])[0]
    if (!bound || !step?.onResult || !rec || !atStep(rec, step) || !arrival || arrival.at > bound.boundAt || !step.browserSkills?.includes(parseBrowserSkillPath(skill)?.name ?? '')) return null
    return { recordId, pluginId: bound.pluginId, step: bound.step, arrival: arrival.version, title: rec.row.title }
  }
  /** The mark of the member's own work in that consultation, with its run, or null. */
  function markOf(member: Member, conversationId: string, runId: string) {
    const { browserFrames } = companyData.forCompany(member.companyId)
    const run = browserFrames.run(runId)
    const mark = run && run.userId === member.userId && run.conversationId === conversationId ? browserFrames.runStep(runId) : null
    return run && mark ? { run, mark } : null
  }
  /** What that work's end did already, while the record still stands where it put it: told again (the answer was lost), the same answer. */
  function movedAlready(member: Member, conversationId: string, runId: string): PluginStepResultMove | null {
    const { records } = companyData.forCompany(member.companyId)
    const recordId = markOf(member, conversationId, runId)?.mark.recordId
    const arrival = recordId === undefined ? undefined : records.arrivals([recordId])[0]
    const rec = recordId !== undefined && arrival?.siteRunId === runId ? readable(member, recordId) : null
    const entry = rec && recordId !== undefined ? records.ledger(recordId).find(e => e.version === arrival?.version) : undefined
    if (!rec || !entry) return null
    const def = currentTypes(records).get(rec.row.type)?.definition
    return { record: rec.row.title, action: def?.actions[entry.action]?.label ?? entry.action, state: def?.stateLabels?.[rec.state] ?? null, moved: true }
  }
  /**
   * The action the end of work on a site takes (`on_result`), or null; `notEnded`: the work is still going, tell it again
   * after its end. The result is the app's word; the work must be marked for the very wait the record stands in now
   * (`siteWorkFor`), and what this server holds of the step's works must bear the result out (`siteWorksBearOut`).
   */
  function resultMove(member: Member, conversationId: string, runId: string, r: BrowserResult) {
    const { browserFrames, pluginSteps } = companyData.forCompany(member.companyId)
    const own = markOf(member, conversationId, runId)
    if (!own) return null
    const { run, mark } = own
    if (run.state !== 'ended') return 'notEnded' as const
    // A `done` is kept as such only once borne out below; until then it is no list come through, yet still an answer.
    browserFrames.setRunStepResult(runId, r.result === 'done' ? 'unknown' : r.result)
    const result = r.wait === undefined ? STEP_MOVING_RESULTS.find(x => x === r.result) : undefined
    const said = result && namedMove(member.companyId, mark.recordId, mark, s => s.onResult?.[result])
    if (!result || !said || said.stopped) return null
    const works = browserFrames.worksOfStep(mark.recordId, mark.pluginId, mark.step)
    const work = works.find(w => w.runId === runId)
    const doubts = new Set(browserFrames.writesInDoubt().map(w => w.runId))
    // Work marked for nothing, of anyone's consultation about this record, may have been for it (an older app, no record named).
    const unmarked = [...doubts].some((id) => {
      const other = browserFrames.runStep(id) === null ? browserFrames.run(id) : null
      return !!other?.conversationId && pluginSteps.consultationStep(other.userId, other.conversationId)?.recordId === mark.recordId
    })
    if (!work || unmarked || !siteResultBearsOut(works, work, r, doubts)) return null
    if (r.result === 'done') browserFrames.setRunStepResult(runId, r.result)
    if (!siteWorksBearOut(works, work, r, doubts)) return null
    const m = moveStanding(member, mark.recordId, said, arrival => arrival.version === mark.arrival)
    return m && { ...m, note: resultMoveNote(result, run.host) }
  }
  /**
   * A step with `on_sent` did its part since the record came to its state: the record waits for its person to send, and is
   * no AI's turn again until it comes back there. A correction is asked for by itself.
   */
  function handedOver(companyId: string, recordId: string, pluginId: string, name: string, step: PluginStep): boolean {
    if (!step.onSent || !onSentOf(companyId, recordId, { pluginId, step: name })) return false
    const { aiRuns, records } = companyData.forCompany(companyId)
    const arrived = records.arrivals([recordId])[0]?.at
    return arrived !== undefined && aiRuns.newestRunsOf({ kind: 'record', id: recordId }, RUNS_LOOKED_AT)
      .some(r => r.step === `${pluginId}__${name}` && r.state === 'done' && !r.revises && r.createdAt >= arrived)
  }
  const turnPeople = (member: Member) => [member.userId, ...deps.actsFor(member.companyId, member.userId)]
  const isMine = (member: Member, fields: Record<string, unknown>) => {
    const ids = turnPeople(member)
    return ids.includes(fields.assignee as string) || ids.includes(fields.next_actor as string)
  }

  /**
   * Whether the member takes up this step now as far as its run's waits say (services/run-waits.ts): not while it waits,
   * and after one only as whoever goes on with it (`goesOnWith`) — a colleague who answered does not, though they may be
   * its 次にやる人. The turns' list and the claim ask this one rule.
   */
  function goesOnHere(member: Member, recordId: string, runStep: string, fields: Record<string, unknown>): boolean {
    const s = deps.standing?.(member.companyId, recordId, runStep)
    if (!s || (!s.waiting && s.waitedFor === null)) return true
    const holder = s.waitedFor === null ? null : goesOnWith(s.waitedFor, fields)
    return !s.waiting && holder !== null && turnPeople(member).includes(holder)
  }

  /** What the step's run on a record goes on from, as its turn says it (`PluginStepTurn.goesOnFrom`). */
  function goesOnFrom(companyId: string, recordId: string, st: { pluginId: string; name: string }): { goesOnFrom?: string } {
    const from = deps.standing?.(companyId, recordId, `${st.pluginId}__${st.name}`).goesOnFrom
    return from ? { goesOnFrom: from } : {}
  }

  /**
   * The one action that takes a まとまり to an `ai_turn` step, for the AI; null: already at one, or zero or two and more (no
   * guessing). No await, so what was checked beside it still holds: the operator's stop is as last read (`stoppedNow`, which
   * answers stopped when that is old), read anew by those who begin something (`refreshStops`).
   */
  function actionToStep(companyId: string, bundle: { row: RecordRow; state: string }, onMany?: () => void): { action: string; plugins: string[] } | null {
    const handle = companyData.forCompany(companyId)
    /** The steps' states, each with the plugins that have one there. */
    const states = new Map<string, string[]>()
    for (const i of handle.plugins.installs()) {
      if (!i.enabled) continue
      const m = shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest
      if (!m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2 || shelf.stoppedNow(i.pluginId, i.version)) continue
      for (const step of Object.values(m.steps)) {
        if (isStateStep(step) && step.start === 'ai_turn' && step.for.type === bundle.row.type) states.set(step.for.state, [...(states.get(step.for.state) ?? []), i.pluginId])
      }
    }
    if (states.size === 0 || states.has(bundle.state)) return null
    const def = currentTypes(handle.records).get(bundle.row.type)?.definition
    const moves = Object.entries(def?.actions ?? {}).filter(([, a]) =>
      a.to !== null && a.to !== undefined && states.has(a.to) && (a.from?.includes(bundle.state) ?? false) && a.who.includes('ai'))
    if (moves.length > 1) onMany?.()
    return moves.length === 1 ? { action: moves[0][0], plugins: states.get(moves[0][1].to as string)! } : null
  }

  /**
   * The まとまり of a meeting moves to its business plugin's step (`afterAct` says when and how); null when there is nothing to do.
   * `againSince` (［もう一度］): when the meeting was read or linked — a step asked for since then is left as it is, so what
   * was prepared once is not prepared again.
   */
  async function startAfterMeeting(member: Member, actor: ActorInput, meetingId: string, againSince: string | null = null): Promise<Outcome<unknown> | null> {
    const handle = companyData.forCompany(member.companyId)
    const bundleId = handle.records.linksFrom([meetingId]).find(l => l.name === 'bundle' && l.targetId)?.targetId
    const bundle = bundleId ? readable(member, bundleId) : null
    if (!bundleId || !bundle || !deps.act) return null
    // A person's step the company starts by itself is asked for now; it runs once the まとまり is at its state.
    for (const i of handle.plugins.installs()) {
      if (!i.enabled) continue
      const m = shelf.find(member.companyId, i.pluginId, i.version)?.pkg.manifest
      if (!m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2) continue
      for (const [name, step] of Object.entries(m.steps)) {
        if (!isStateStep(step) || step.for.type !== bundle.row.type || !startsByItself(member.companyId, i.pluginId, name, step)) continue
        const made = againSince === null ? null : repo(member.companyId).requestMade(bundleId, i.pluginId, name)
        if (made && (made.meetingId === meetingId || made.requestedAt >= againSince!)) continue
        const row = { recordId: bundleId, pluginId: i.pluginId, step: name, at: clock.now(), meetingId }
        // Its Skill taken over by a set watch: asked, but closed by that job at once — nobody's turn (§3 ④).
        const job = takenBy(member.companyId, bundleId, i.pluginId, name)
        if (job) repo(member.companyId).requestTakenByJob({ ...row, jobId: job })
        else repo(member.companyId).request(row)
      }
    }
    // Two ways there is the types' doing: no person's press mends it, so it is only written here for who runs the server.
    const move = actionToStep(member.companyId, bundle, () => { if (againSince === null) logError('plugins', 'a meeting read has more than one way to its step', undefined, { companyId: logId(member.companyId) }) })
    if (!move) return null
    const row = handle.records.byIds([meetingId])[0]
    // The まとまり's readers see this note: an owner-only or members-only meeting is not named there
    // (records.md "Members-only records" — its title and id stay with its own readers), nor one
    // inside a private folder or a read-restricted place (server.md "Groups": its readers may be
    // fewer than the まとまり's; the name is left out even when they are the same people).
    const place = row ? (row.path ?? row.folder ?? '') : ''
    const gated = !!row && place !== '' && handle.scopes.listWithRules().some(s => isGate(s) && isSameOrAncestorPath(s.path, place))
    const restricted = !row || row.personalOwner !== null || row.members !== null || row.audience !== null || gated
    const note = restricted ? '会議を読んだあと' : `会議「${row.title.slice(0, 80)}」（${meetingId}）を読んだあと`.slice(0, 200)
    return deps.act(member, aiFor(actor), bundleId, move.action, { expectedVersion: bundle.version, note })
  }
  // A person's choice moves it as their AI too: the step it leads to is the AI's turn, asked for by their press.
  // (Not through a plugin's screen, which may write without a press, nor from an outside system.)
  const aiFor = (actor: ActorInput): ActorInput => (actor.kind === 'ai' ? actor
    : { kind: 'ai', conversationId: null, runId: null, ...(actor.kind === 'human' && !actor.via ? { afterPress: true as const } : {}) })

  /**
   * **Which of the two a meeting starts** — the one copy, asked when a record is opened, for each turn listed, inside each claim and
   * at each write of a run: a meeting that still asks which まとまり it is (`meetingAsksBundle`: someone from outside, none
   * linked, 「ない」 not said; how many came from outside not known = none) is an `opens_on` step's; any other is not (with
   * a まとまり it is that まとまり's step's, `startAfterMeeting`). A meeting gone asks nothing.
   */
  function meetingIsOpen(companyId: string, meetingId: string): boolean {
    const { records } = companyData.forCompany(companyId)
    const row = RECORD_ID_RE.test(meetingId) ? records.byIds([meetingId])[0] : undefined
    // A meeting of one person alone (「持ち主だけ」) is never work that starts by itself.
    if (!row || row.type !== 'meeting' || row.removedAt !== null || row.personalOwner !== null) return false
    const external = parseFields(records.states([meetingId])[0]?.fields).external_count
    return meetingAsksBundle({
      externalAttendees: typeof external === 'number' ? external : 0,
      hasBundle: records.linksFrom([meetingId]).some(l => l.name === 'bundle' && l.targetId !== null),
      noBundleChosen: records.ledger(meetingId).some(e => e.action === MEETING_NO_BUNDLE_ACTION),
    })
  }
  /**
   * A record a step opened by itself that its person has not pressed for yet: a plugin's record that is one person's alone
   * (only `openForMeeting` makes such a one, and `pressed` places it). Told by the record, never by the step at work on it: a
   * second step going on from it is as little asked for as the first.
   */
  const unpressed = (companyId: string, row: Pick<RecordAccessRow, 'type' | 'personalOwner'> | null | undefined): boolean =>
    !!row && row.personalOwner !== null && companyData.forCompany(companyId).records.typeVersions().some(t => t.name === row.type && t.source === 'plugin')
  /** The field naming the meeting a record was opened for: its step's own, or — not pressed yet — that of any step of the plugin opening its type. */
  function openingField(companyId: string, pluginId: string, step: PluginStep, row: Pick<RecordAccessRow, 'type' | 'personalOwner'> | null | undefined): string | null {
    if (step.opensOn) return step.opensOn.field
    if (!row || !unpressed(companyId, row)) return null
    const install = companyData.forCompany(companyId).plugins.install(pluginId)
    const steps = install ? shelf.find(companyId, pluginId, install.version)?.pkg.manifest.steps ?? {} : {}
    return Object.values(steps).find(s => s.opensOn && s.for?.type === row.type)?.opensOn?.field ?? null
  }
  /** Whether a record opened for a meeting is still a step's to go on with: the meeting it names is open (one that names none — made another way — is). */
  function openingStands(companyId: string, pluginId: string, step: PluginStep, row: Pick<RecordAccessRow, 'type' | 'personalOwner'> | null | undefined, fields: Record<string, unknown>): boolean {
    const field = openingField(companyId, pluginId, step, row)
    const meetingId = field === null ? null : fields[field]
    return typeof meetingId !== 'string' || meetingId === '' || meetingIsOpen(companyId, meetingId)
  }
  /** Where a plugin's record goes when nobody said: where the plugin's records are put, else the person's own department. */
  function usualFolder(member: Member, pluginId: string): string | null {
    const handle = companyData.forCompany(member.companyId)
    return deps.opening?.foldersOf(member.companyId, pluginId)[0] ?? defaultBundleFolder({
      departments: handle.departments.list().map(d => ({ id: d.id, folder: d.folder })), mine: handle.tasks.departmentIdsOf(member.userId), onScreen: null,
    })
  }

  /**
   * A meeting read without a まとまり: each installed step that `opens_on` it gets its record, for the member whose AI read
   * it and by that AI — so only for one who may make it (`create_who`) where the plugin's records are put. It is theirs alone,
   * no owner or admin included, until they press what it brought (`pressed`). **Once per meeting and step**: the record's id is made of the two (the table's primary key),
   * so a second reading, another PC or two at once find it taken and make nothing. Best effort like the move above: stopped
   * in between, nothing is opened (the person asks from the plugin's screen), never twice.
   */
  async function openForMeeting(member: Member, actor: ActorInput, meetingId: string): Promise<void> {
    const opening = deps.opening
    if (!opening || actor.kind !== 'ai' || !readable(member, meetingId) || !meetingIsOpen(member.companyId, meetingId)) return
    const handle = companyData.forCompany(member.companyId)
    for (const i of handle.plugins.installs()) {
      const steps = shelf.find(member.companyId, i.pluginId, i.version)?.pkg.manifest.steps ?? {}
      for (const name of Object.keys(steps).filter(n => steps[n].opensOn)) {
        const step = installedStep(member.companyId, i.pluginId, name)?.step
        if (!step?.opensOn || !isStateStep(step) || await shelf.isStopped(i.pluginId, i.version)) continue
        if (deps.switchStops?.(member.companyId, member.userId, `${i.pluginId}__${name}`) || takenBy(member.companyId, null, i.pluginId, name)) continue
        const made = opening.create(member, actor, {
          type: step.for.type, title: step.label.slice(0, 200), folder: usualFolder(member, i.pluginId), fields: { assignee: member.userId, [step.opensOn.field]: meetingId },
        }, { id: newRecordId(step.for.type, opening.sha256(`step-opened:${i.pluginId}__${name}:${meetingId}`).slice(0, 24)), alone: true })
        if (!made.ok && made.body.code !== 'ID_TAKEN') {
          logError('plugins', 'a step was not opened for a meeting read', undefined, { companyId: logId(member.companyId), reason: logCode(made.kind) })
        }
      }
    }
  }

  /**
   * A read meeting's まとまり untouched since the meeting was read or first linked (that entry), whoever asks: nothing changed
   * its state, nobody wrote on it since (a person, their AI in a consultation, the outside system: an old meeting must not be
   * reflected over it; only an automatic run's writes do not count). A meeting moved to another まとまり starts nothing.
   */
  function untouchedSince(companyId: string, meetingId: string): { bundleId: string; since: LedgerEntry } | null {
    const { records } = companyData.forCompany(companyId)
    const row = RECORD_ID_RE.test(meetingId) ? records.byIds([meetingId])[0] : undefined
    if (!row || row.removedAt !== null || row.type !== 'meeting' || records.states([meetingId])[0]?.state !== 'read') return null
    const bundleId = records.linksFrom([meetingId]).find(l => l.name === 'bundle' && l.targetId)?.targetId
    if (!bundleId) return null
    const since = records.ledger(meetingId).filter(e => MEETING_READ_ACTIONS.includes(e.action)).at(-1)
    if (!since || clock.nowMs() - Date.parse(since.at) > NOT_STARTED_DAYS * 86_400_000) return null
    const before = since.changes.find(c => c.field === 'links.bundle')?.before
    if (since.action === MEETING_BUNDLE_LINKED_ACTION && before !== null && before !== undefined && String(before) !== '') return null
    if (records.ledger(bundleId).some(e => e.at >= since.at && (e.fromState !== e.toState || e.actorKind !== 'ai' || !e.runId))) return null
    return { bundleId, since }
  }

  /** The one way to a step still open from where the まとまり is, its plugin on already when the meeting was read or linked. */
  function wayStill(companyId: string, bundle: { row: RecordRow; state: string }, since: LedgerEntry) {
    const move = actionToStep(companyId, bundle)
    const on = (pluginId: string) => companyData.forCompany(companyId).plugins.history(pluginId, 100).find(h => h.action === 'enable')?.at ?? ''
    return move?.plugins.some(p => on(p) <= since.at) ? move : null
  }

  /**
   * A read meeting's まとまり that should have moved to its step and did not (the reaction after the act is best effort, so
   * a failure of it left no trace). Told only to whom the まとまり is, who reads both. Null: nothing to say.
   */
  function notStarted(member: Member, meetingId: string) {
    const stands = readable(member, meetingId) ? untouchedSince(member.companyId, meetingId) : null
    const bundle = stands && readable(member, stands.bundleId)
    const move = stands && bundle && isMine(member, bundle.fields) ? wayStill(member.companyId, bundle, stands.since) : null
    return stands && bundle && move ? { ...stands, bundle, move } : null
  }

  /** When the meeting was read or linked, while what follows it has not begun; else null. */
  async function notStartedSince(member: Member, meetingId: string): Promise<string | null> {
    await shelf.refreshStops()
    return notStarted(member, meetingId)?.since.at ?? null
  }

  /**
   * Whether what follows a meeting is as it was at `at`: no business plugin installed anew, moved to another version, turned on
   * or off since, nor its type changed. A step that came later never takes up the day's earlier meetings by itself.
   */
  function sameWaySince(companyId: string, type: string, at: string): boolean {
    const { plugins, records } = companyData.forCompany(companyId)
    const changed = plugins.installs().filter(i => shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest.role === 'business')
      .map(i => plugins.history(i.pluginId, 100).find(h => WAY_CHANGES.includes(h.action))?.at ?? '')
    return [...changed, ...records.typeVersions().filter(t => t.name === type).map(t => t.createdAt)].every(when => when <= at)
  }

  /**
   * One meeting of the clock's `startLate`: the move the reaction did not make, made again for the member who read or linked
   * it; still not made after `START_LATE.tellMs`, whom to tell — the person whose turn the まとまり is, only when their press
   * would pass — else null.
   */
  async function startOneLate(companyId: string, meetingId: string): Promise<LateStart | null> {
    if (!untouchedSince(companyId, meetingId)) return null
    await shelf.refreshStops()
    // From here to the move nothing is awaited: what somebody wrote meanwhile is seen here, or refused by the engine's version.
    const stands = untouchedSince(companyId, meetingId)
    const age = stands ? clock.nowMs() - Date.parse(stands.since.at) : 0
    if (!stands || age < START_LATE.fromMs || age > START_LATE.untilMs) return null
    const { bundleId, since } = stands
    const { records } = companyData.forCompany(companyId)
    const row = records.byIds([bundleId])[0]
    const now = records.states([bundleId])[0]
    if (!row || row.removedAt !== null || !now?.state || !wayStill(companyId, { row, state: now.state }, since) || !sameWaySince(companyId, row.type, since.at)) return null
    const by = deps.memberOf?.(companyId, since.actorId) ?? null
    if (by && aiStopCovers(deps.aiStops?.(by), 'unattended-run')) return null
    if (by && readable(by, meetingId)) {
      const again = await startAfterMeeting(by, { kind: since.actorKind === 'human' ? 'human' : 'ai', conversationId: null, runId: null, via: since.via ?? null }, meetingId, since.at)
        .catch(() => null)
      if (again?.ok) return null
    }
    if (age < START_LATE.tellMs) return null
    const fields = parseFields(now.fields)
    const person = [fields.next_actor, fields.assignee].find((p): p is string => typeof p === 'string' && p !== '')
    const member = person ? deps.memberOf?.(companyId, person) ?? null : null
    const theirs = member && notStarted(member, meetingId)
    if (!member || !theirs || aiStopCovers(deps.aiStops?.(member), 'unattended-run') || !await deps.wouldAct?.(member, aiFor({ kind: 'human' }), bundleId, theirs.move.action, { expectedVersion: theirs.bundle.version })) return null
    return { userId: member.userId, meetingId, version: since.version }
  }

  /** The pinned version's step when it may still run; false when the pin may not run now. */
  async function pinnedVersionStep(companyId: string, pin: Extract<PluginStepProcedurePin, { source: 'plugin' }>, stepName: string): Promise<PluginStep | false> {
    const found = shelf.find(companyId, pin.pluginId, pin.version)
    if (!found || found.fingerprint !== pin.fingerprint) return false
    if (await shelf.isStopped(pin.pluginId, pin.version)) return false
    return stepOf(found.pkg.manifest, stepName) ?? false
  }

  /**
   * The procedure a work runs for a step (pinning it at the first run) and
   * the step's ceiling. `rec` is the record as the caller read it now.
   */
  async function pinFor(
    member: Member, rec: { row: RecordRow; state: string }, pluginId: string, stepName: string, depth = 0,
  ): Promise<Outcome<{ pin: PluginStepProcedurePin; step: PluginStep }>> {
    const inst = installedStep(member.companyId, pluginId, stepName)
    if (!inst) return refuse('not-found', PLUGIN_STEP_NOT_FOUND.error, { code: PLUGIN_STEP_NOT_FOUND.code })
    // The operator's stop of the installed version stops every work of the plugin, pinned or not.
    if (await shelf.isStopped(pluginId, inst.version)) return refuse('conflict', PROCEDURE_STOPPED.error, { code: PROCEDURE_STOPPED.code })
    const r = repo(member.companyId)
    const at = clock.now()
    const existing = r.pin(rec.row.id, pluginId, stepName)
    if (existing) {
      const pin = existing.pin
      if (pin.source === 'company_skill') return ok({ pin, step: inst.step })
      if (pin.version === inst.version) {
        if (pin.fingerprint !== inst.fingerprint) return refuse('conflict', PROCEDURE_UNAVAILABLE.error, { code: PROCEDURE_UNAVAILABLE.code })
        return ok({ pin, step: inst.step })
      }
      // An upgrade point of the installed version: the work moves to it here.
      const up = inst.manifest.upgrade
      if (up && comparePluginVersions(pin.version, up.from) >= 0 && comparePluginVersions(pin.version, inst.version) < 0
        && up.at.some(p => p.type === rec.row.type && p.state === rec.state)) {
        const next: PluginStepProcedurePin = { source: 'plugin', pluginId, version: inst.version, fingerprint: inst.fingerprint }
        if (r.movePin(rec.row.id, pluginId, stepName, pin, next, at)) return ok({ pin: next, step: inst.step })
        return depth < 2 ? pinFor(member, rec, pluginId, stepName, depth + 1) : refuse('conflict', PROCEDURE_UNAVAILABLE.error, { code: PROCEDURE_UNAVAILABLE.code })
      }
      const pinned = await pinnedVersionStep(member.companyId, pin, stepName)
      if (pinned === false) return refuse('conflict', PROCEDURE_STOPPED.error, { code: PROCEDURE_STOPPED.code })
      return ok({ pin, step: narrowed(inst.step, pinned) })
    }
    // The first run: the company's Skill when it chose one for an overridable step, else the plugin's procedure.
    let pin: PluginStepProcedurePin = { source: 'plugin', pluginId, version: inst.version, fingerprint: inst.fingerprint }
    const skill = r.stepSkills(pluginId)[stepName]
    if (skill && inst.step.procedure.overridable && isValidSkillName(skill)) {
      const tree = await deps.skillTree(member.companyId, skill)
      if (!tree) return refuse('conflict', STEP_SKILL_MISSING.error, { code: STEP_SKILL_MISSING.code })
      pin = { source: 'company_skill', skill, fingerprint: tree }
    }
    if (r.insertPin({ recordId: rec.row.id, pluginId, step: stepName, pin, pinnedAt: at, updatedAt: at })) return ok({ pin, step: inst.step })
    // Another PC's first run won: use what it pinned.
    return depth < 2 ? pinFor(member, rec, pluginId, stepName, depth + 1) : refuse('conflict', PROCEDURE_UNAVAILABLE.error, { code: PROCEDURE_UNAVAILABLE.code })
  }

  const stepView = (companyId: string, pluginId: string, name: string, step: PluginStep): PluginStepView => ({
    pluginId, step: name, label: step.label, start: step.start, procedure: step.procedure.default, tools: [...step.tools], connectorRoles: [...step.connectorRoles],
    ...(step.actions ? { actions: [...step.actions] } : {}), ...(step.creates ? { creates: [...step.creates] } : {}), ...(step.computes?.length ? { computes: [...step.computes] } : {}), ...(step.programs?.length ? { programs: [...step.programs] } : {}),
    deliverableFolder: deliverableFolderOf(name, step.label, settingOf(companyId, pluginId, name).deliverableFolder),
  })

  /** A record's pin of a step (none before its first run) and the step it runs: the installed one narrowed by the pinned version's. */
  function pinnedOn(companyId: string, recordId: string, pluginId: string, name: string, installed: PluginStep): { pin: PluginStepProcedurePin | null; step: PluginStep } {
    const pin = repo(companyId).pin(recordId, pluginId, name)?.pin ?? null
    if (!pin || pin.source !== 'plugin') return { pin, step: installed }
    const found = shelf.find(companyId, pin.pluginId, pin.version)
    const pinned = found && found.fingerprint === pin.fingerprint ? stepOf(found.pkg.manifest, name) : null
    return { pin, step: narrowed(installed, pinned) }
  }

  /** GET /plugins/:pluginId/step-skills — owner / admin: each step, whether it is overridable, the company's Skill. */
  function stepSkills(member: Member, pluginId: string): Outcome<PluginStepSkillsView> {
    const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
    if (!allowed.ok) return allowed
    const m = installedManifest(member.companyId, pluginId)
    if (!m) return refuse('not-found', PLUGIN_NOT_FOUND.error, { code: PLUGIN_NOT_FOUND.code })
    const chosen = repo(member.companyId).stepSkills(pluginId)
    const settings = repo(member.companyId).stepSettings(pluginId)
    const own = <T>(o: Record<string, T>, k: string): T | null => Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null
    return ok({
      steps: Object.entries(m.steps).map(([name, s]) => ({
        step: name, label: s.label, overridable: s.procedure.overridable, skill: own(chosen, name),
        start: s.start, autoStart: s.start === 'person' && (own(settings, name)?.autoStart ?? false),
        deliverableFolder: deliverableFolderOf(name, s.label, own(settings, name)?.deliverableFolder),
        deliverableFolderChosen: own(settings, name)?.deliverableFolder ?? null,
      })),
    })
  }

  /** The installed business plugin's declaration (any switch position), or null. */
  function installedManifest(companyId: string, pluginId: string): PluginManifest | null {
    const install = typeof pluginId === 'string' && pluginId.length <= 40 ? companyData.forCompany(companyId).plugins.install(pluginId) : null
    const m = install ? shelf.find(companyId, pluginId, install.version)?.pkg.manifest : undefined
    return m && m.role === 'business' ? m : null
  }

  /** The steps installed and on that start on what arrives from outside (step-arrivals.ts). */
  function arrivalSteps(companyId: string): InstalledArrivalStep[] {
    const handle = companyData.forCompany(companyId)
    return handle.plugins.installs().filter(i => i.enabled).flatMap(i =>
      Object.keys(shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest.steps ?? {}).flatMap(name => {
        const inst = installedStep(companyId, i.pluginId, name)
        const about = inst && isArrivalStep(inst.step) ? currentTypes(handle.records).get(inst.step.when.about)?.definition : undefined
        const child = inst && isSettledStep(inst.step) ? currentTypes(handle.records).get(inst.step.when.of)?.definition ?? null : null
        return inst && isArrivalStep(inst.step) && about ? [{ pluginId: i.pluginId, name, step: inst.step, about, child, manifest: inst.manifest }] : []
      }))
  }

  const service = {
    stepSkills,
    stepJobs,

    /**
     * What a business plugin's step made for a record, for that plugin's screen (係 C3, `records.made_files`): the files
     * linked from the newest made やること — open or done (still there once checked), not one put away — carrying a
     * preparation that **the member's run of this plugin's step on this
     * record** made — an automatic run, or their own consultation bound to the step (a start from the plugin's screen, which has
     * no run); the task's first ledger entry says which — only links into `.personal/` that the
     * member made (their own, on their PC). Another plugin's, another member's, or a link outside `.personal/`: never.
     * `pluginId` null: any business plugin's step (the member's own consultation asks, not a plugin's screen).
     */
    madeFiles(member: Member, recordId: string, pluginId: string | null): { taskId: string; files: Array<{ path: string }> } | null {
      if (!RECORD_ID_RE.test(recordId) || !readable(member, recordId)) return null
      const handle = companyData.forCompany(member.companyId)
      const taskIds = [...new Set(handle.records.linksTo([recordId]).filter(l => l.name === 'bundle').map(l => l.sourceId))].slice(0, 200)
      const found: Array<{ taskId: string; at: string }> = []
      for (const taskId of taskIds) {
        const task = readable(member, taskId)
        if (!task || task.row.type !== 'task' || REMOVED_TASK_STATES.includes(task.state)) continue
        const prep = task.fields.prep_summary
        if (typeof prep !== 'string' || prep.trim() === '') continue
        // The member's own run only: a colleague's newer preparation does not hide the member's (review).
        const first = handle.records.ledger(taskId)[0]
        const run = first?.runId && first.actorId === member.userId ? handle.aiRuns.byId(first.runId) : null
        const onRecord = run ? handle.aiRuns.recordOf(run) : null
        const ofRun = run && onRecord ? { recordId: onRecord, pluginId: parsePluginRunStep(run.step)?.pluginId } : null
        const ofConsultation = first && !first.runId && first.conversationId && first.actorId === member.userId
          ? handle.pluginSteps.consultationStep(member.userId, first.conversationId) : null
        const bound = ofRun ?? ofConsultation
        if (!bound?.pluginId || bound.recordId !== recordId || (pluginId !== null && bound.pluginId !== pluginId)) continue
        found.push({ taskId, at: first.at })
      }
      found.sort((a, b) => b.at.localeCompare(a.at))
      const newest = found[0]
      if (!newest) return null
      // The folder read now too (records.ts's detail does the same): a link made before the member lost the folder stays out.
      const reader = recordReader(member, handle.scopes.listWithRules())
      const files = handle.records.linksFrom([newest.taskId])
        .filter(l => l.targetPath !== null && isPersonalPath(l.targetPath) && l.createdBy === member.userId && reader.file(l.targetPath))
        .map(l => ({ path: l.targetPath as string }))
      return { taskId: newest.taskId, files }
    },

    /**
     * The states of `type` where a business plugin's step runs as 「AI の番」 now — an `ai_turn` step, or a `start: person`
     * step the company starts by itself — of every enabled contract-2 business plugin (a stopped version counts too: the
     * safe side). An event-triggered job never watches one (jobs.md "Event-triggered jobs", owner decision ⑧).
     */
    aiStepStates(companyId: string, type: string): ReadonlySet<string> {
      const states = new Set<string>()
      for (const i of companyData.forCompany(companyId).plugins.installs()) {
        if (!i.enabled) continue
        const m = shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest
        if (!m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2) continue
        for (const [name, step] of Object.entries(m.steps)) {
          if (!isStateStep(step)) continue
          if (step.for.type === type && (step.start === 'ai_turn' || startsByItself(companyId, i.pluginId, name, step))) states.add(step.for.state)
        }
      }
      return states
    },

    /**
     * After a meeting became `read`, or its まとまり was chosen after the reading (the record
     * engine's after-act, plan C5; the minutes service's link): its まとまり moves to
     * a business plugin's `ai_turn` step, so that step (e.g. 「会議を案件に反映する」) becomes the
     * AI's turn. The まとまり's type must be one an enabled contract-2 business plugin has an
     * `ai_turn` step for; exactly one action of that type must lead there (`to` = a step's state,
     * the current state in `from`, `ai` in `who`). It runs as the same AI for the member who read
     * the meeting or chose its まとまり (the engine's `who` / `mayAct` apply), its note naming the meeting (not an owner-only or members-only one). Zero or two
     * or more such actions, already at a step's state, no permission or a version conflict →
     * nothing: no guessing. The core never names a business operation (owner rule).
     */
    async afterAct(member: Member, actor: ActorInput, done: { recordId: string; type: string; action: string; toState: string | null }): Promise<void> {
      if (done.type !== 'meeting' || done.toState !== 'read' || !MEETING_READ_ACTIONS.includes(done.action)) return
      await shelf.refreshStops()
      const moved = await startAfterMeeting(member, actor, done.recordId)
      // Someone wrote on the まとまり in that very moment: once more from where it is now (theirs would hide it from the clock).
      if (moved && !moved.ok && moved.body.code === 'VERSION_CONFLICT') await startAfterMeeting(member, actor, done.recordId, clock.now())
      // Only its reading opens a step's record (`opens_on`), never a まとまり chosen later.
      if (done.action !== MEETING_BUNDLE_LINKED_ACTION) await openForMeeting(member, actor, done.recordId)
    },

    /**
     * The server clock's: what a meeting of the last day should have begun and did not is begun again, by the same move for the
     * same member (the engine decides as it did, its compare-and-set keeps it once). Answers whom to tell of what still did not.
     */
    async startLate(companyId: string, limit: number): Promise<LateStart[]> {
      const late: LateStart[] = []
      const changedSince = new Date(clock.nowMs() - START_LATE.untilMs).toISOString()
      for (const m of companyData.forCompany(companyId).records.candidates({ types: ['meeting'], states: ['read'], changedSince }, limit)) {
        try {
          const told = await startOneLate(companyId, m.id)
          if (told) late.push(told)
        } catch (error) {
          logError('plugins', 'a meeting was not looked at again', error, { companyId: logId(companyId) })
        }
      }
      return late
    },

    /** Whether a notice that it has not begun still stands for its reader: false once the まとまり moved, was written on, is no longer theirs, or the way is gone (［もう一度］ is not there). */
    stillNotStarted: (member: Member, meetingId: string): boolean => notStarted(member, meetingId) !== null,

    /** GET /me/plugin-steps/meetings/:recordId — whether what follows the meeting has not begun (`notStarted`). */
    async afterMeeting(member: Member, meetingId: string): Promise<Outcome<PluginStepAfterMeeting>> {
      return ok({ notStarted: await notStartedSince(member, meetingId) !== null })
    },

    /**
     * POST …/start — ［もう一度］: the same move, by the member's own press. Begun meanwhile (another PC, a second press):
     * nothing is done twice and `started` is false; the engine's compare-and-set decides between two at once.
     */
    async startAfterMeetingAgain(member: Member, meetingId: string): Promise<Outcome<PluginStepAfterMeeting>> {
      if (!readable(member, meetingId)) return refuse('not-found', PLUGIN_STEP_NOT_FOUND.error, { code: PLUGIN_STEP_NOT_FOUND.code })
      const since = await notStartedSince(member, meetingId)
      if (since === null) return ok({ notStarted: false, started: false })
      const moved = await startAfterMeeting(member, { kind: 'human' }, meetingId, since)
      if (moved?.ok) return ok({ notStarted: false, started: true })
      const still = await notStartedSince(member, meetingId) !== null
      return still && moved ? moved : ok({ notStarted: still, started: false })
    },

    /** Whether a run's step name is a business plugin's (`<pluginId>__<step>`). */
    isPluginStep: (runStep: string): boolean => parsePluginRunStep(runStep) !== null,

    /**
     * Whether a record is in the member's 「AI の番」 for a plugin step's run
     * (`<pluginId>__<step>`): readable, at the step's state, the step `start:
     * ai_turn`, the member (or whom they cover) its assignee or next actor.
     */
    turnOf(member: Member, recordId: string, runStep: string, correcting: boolean): AiTurnCheck {
      if (!companyData.forCompany(member.companyId).records.settings().enabled) return 'disabled'
      const rec = readable(member, recordId)
      if (!rec) return 'not-found'
      const bound = parsePluginRunStep(runStep)
      const inst = bound ? installedStep(member.companyId, bound.pluginId, bound.step) : null
      if (!inst || !isMine(member, rec.fields)) return 'not-ai-turn'
      // 「直す」: the member's earlier run of this step took the record on already.
      if (correcting) return 'yes'
      if (!atStep(rec, inst.step)) return 'not-ai-turn'
      if (inst.step.start === 'ai_turn') return handedOver(member.companyId, recordId, bound!.pluginId, bound!.step, inst.step) ? 'not-ai-turn' : 'yes'
      // A person's step: only when the company starts it by itself and a meeting asked for it.
      return bound && startsByItself(member.companyId, bound.pluginId, bound.step, inst.step)
        && repo(member.companyId).openRequest(recordId, bound.pluginId, bound.step) ? 'yes' : 'not-ai-turn'
    },

    /**
     * Asked inside the claim's transaction, right before a run of `<pluginId>__<step>` is written (4b-4 §3 ④; `RunSubjects.claimed`):
     * the work's Skill — its pin, else the setting its first run would pin — is one a set watch takes over → refused as not the
     * AI's turn, nothing written. A first claim, a re-claim and a claim after 「もう一度」 alike, whatever app sends it; in the same
     * synchronous stretch as the write, so an approval that came while the claim awaited its pin is seen here.
     */
    claimRefusal(member: Member, recordId: string, runStep: string): Refusal | null {
      const bound = parsePluginRunStep(runStep)
      if (!bound) return null
      const step = installedStep(member.companyId, bound.pluginId, bound.step)?.step
      const { records } = companyData.forCompany(member.companyId)
      const stands = !step || openingStands(member.companyId, bound.pluginId, step, records.byIds([recordId])[0], parseFields(records.states([recordId])[0]?.fields))
      if (stands && goesOnHere(member, recordId, runStep, parseFields(records.states([recordId])[0]?.fields)) && !takenBy(member.companyId, recordId, bound.pluginId, bound.step) && !deps.switchStops?.(member.companyId, member.userId, runStep)) return null
      return refuse('conflict', NOT_AI_TURN.error, { code: NOT_AI_TURN.code })
    },

    /** A step with `on_sent` leaves its record where it is: its run is over once the mail it is to prepare is there. */
    endsHere(member: Member, run: { id: string; recordId: string; step: string }): boolean {
      const bound = parsePluginRunStep(run.step)
      if (!bound || !deps.prepared || !onSentOf(member.companyId, run.recordId, bound)) return false
      const mails = deps.prepared.heldBy(member.companyId, run.id).filter(i => i.kind === 'mail').map(i => i.id)
      return companyData.forCompany(member.companyId).records.states(mails).some(s => s.state !== 'discarded')
    },

    /** A run of a plugin step finished as done: it answers the request that started it (a later meeting's stays open). */
    afterDoneRun(member: Member, run: { recordId: string; step: string; createdAt: string }): void {
      const bound = parsePluginRunStep(run.step)
      if (bound) repo(member.companyId).answerRequest(run.recordId, bound.pluginId, bound.step, run.createdAt, clock.now())
    },

    /**
     * An AI's call, as those who keep what it makes ask it — three questions, answered apart:
     * - `asked`: a person asked for it — a consultation, their 「直す」 of a set, or a step's run whose work their own press
     *   brought to it (`pressedBy`: a button of the plugin's screen, a まとまり they chose);
     * - `inRun`: a run makes it, whoever started the run: its person has not looked at it yet;
     * - `unpressed`: its run is on a record that began by itself and is its person's alone still (`unpressed`): nobody has said
     *   yet that its meeting is this business at all, so whatever is made on the way is theirs alone too, also by a 「直す」.
     */
    callOf(member: Member, actor: Pick<ActorInput, 'kind' | 'runId' | 'conversationId'>): StepCall {
      const asked: StepCall = { asked: true, inRun: false, unpressed: false }
      if (actor.kind !== 'ai') return asked
      const handle = companyData.forCompany(member.companyId)
      const runId = actor.runId ?? runClaimedIn(handle, member.userId, actor.conversationId, clock.nowMs())
      if (runId === null) return asked
      const run = handle.aiRuns.byId(runId)
      if (!run) return { asked: false, inRun: true, unpressed: false }
      const recordId = handle.aiRuns.recordOf(run)
      const bound = recordId === null ? null : parsePluginRunStep(run.step)
      // A run something from outside began was brought by nobody's press, whoever brought its record there.
      const turn = !!bound && run.subject.kind === 'record' && installedStep(member.companyId, bound.pluginId, bound.step)?.step.start === 'ai_turn'
      return {
        asked: !!run.revises || turn && pressedBy(member, handle.records.arrivals([recordId ?? ''])[0], uiAppIn(member.companyId)),
        inRun: true,
        unpressed: !!bound && unpressed(member.companyId, handle.records.byIds([recordId ?? ''])[0]),
      }
    },

    /**
     * The member pressed (approved, sent) what came of a record that began by itself, theirs alone until now: it stands where
     * the plugin's records do from here on, read by whom its type says. Only that record: the one the run that made the
     * request or the draft was on, or — asked without a run — the one the request names. Nothing is looked for beyond the two,
     * and nothing else moves with it: a request made again in a consultation, or what the AI made on the way, is shown by the
     * person from its own card. Called with the press; not placed (no folder, one they do not read, an error) it stays theirs
     * alone. Never throws: what was pressed is sent already.
     */
    pressed(member: Member, by: StepPress): void {
      const handle = companyData.forCompany(member.companyId)
      const { aiRuns, records } = handle
      const run = by.runId ? aiRuns.byId(by.runId) : null
      const onRecord = run ? handle.aiRuns.recordOf(run) : null
      const bound = run && onRecord ? parsePluginRunStep(run.step) : null
      const [id, pluginId] = onRecord && bound ? [onRecord, bound.pluginId] : [by.recordId, by.pluginId]
      const row = id && pluginId ? records.byIds([id])[0] : undefined
      const folder = row && pluginId && row.personalOwner === member.userId && unpressed(member.companyId, row) ? usualFolder(member, pluginId) : null
      if (!row || !folder || !deps.opening) return
      let failed: string | null = null
      try {
        const placed = deps.opening.share(member, { kind: 'human' }, row.id, { folder, expectedVersion: records.states([row.id])[0]?.version ?? 0 })
        if (!placed.ok) failed = placed.kind
      } catch { failed = 'error' }
      if (failed) logError('plugins', "a record that began by itself stays its person's alone", undefined, { companyId: logId(member.companyId), reason: logCode(failed) })
    },

    /** What sending this mail moves (`on_sent`), as its card says it; null: nothing. */
    afterSent(member: Member, messageId: string): MailAfterSent | null {
      const m = sentMove(member, messageId, companyData.forCompany(member.companyId).records.states([messageId])[0]?.state === 'sent')
      return m && { record: m.title, action: m.label, state: m.to }
    },

    /**
     * The mail went out: the step's `on_sent` action, as the person who sent it — the button they would have pressed next,
     * with that button's rules (`who`, the state, the version) and its meaning in the history. Never throws and never tried
     * again by itself: refused or cut off, the record stays, and the mail's card says so (`afterSent` of a sent mail).
     */
    async moveSent(member: Member, messageId: string): Promise<void> {
      if (companyData.forCompany(member.companyId).records.states([messageId])[0]?.state !== 'sent') return
      const m = sentMove(member, messageId)
      const failed = m && await takeMove(member, m)
      if (failed) logError('plugins', 'a mail went out and its record did not move', undefined, { companyId: logId(member.companyId), reason: logCode(failed) })
    },

    siteWorkFor,
    /** What the steps say about sending on a site, for the frames' start and permit (step-sends.ts). */
    sends: createStepSends({ companyData, shelf }),

    /**
     * POST /me/plugin-steps/results { conversationId, runId, result } — the app tells how the work on a site ended, once the
     * turn it was asked in is over: the step's `on_result` action, as the person whose consultation it is. `move` null:
     * nothing goes on by itself, the record is the person's where it stands; `moved: false`: it was refused, and the person
     * presses the action it names; `notEnded`: the work has not ended here yet, told again after its end. Told again
     * once it moved the record: the same answer, while the record stands there, and no second move.
     */
    async moveOnResult(member: Member, body: unknown): Promise<Outcome<{ move: PluginStepResultMove | null; notEnded?: true }>> {
      const b = typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null
      const result = readBrowserResult(b?.result)
      if (typeof b?.conversationId !== 'string' || typeof b.runId !== 'string' || !result) return refuse('bad-request', 'conversationId, runId and result (one of the known results)')
      const m = resultMove(member, b.conversationId, b.runId, result)
      if (m === 'notEnded') return ok({ move: null, notEnded: true })
      if (!m) return ok({ move: movedAlready(member, b.conversationId, b.runId) })
      const failed = await takeMove(member, m, b.runId)
      // Told twice at the same moment, the other one took it.
      const taken = failed ? movedAlready(member, b.conversationId, b.runId) : null
      if (taken) return ok({ move: taken })
      if (failed) logError('plugins', 'work on a site ended and its record did not move', undefined, { companyId: logId(member.companyId), reason: logCode(failed) })
      return ok({ move: { record: m.title, action: m.label, state: m.to, moved: !failed } })
    },

    /** The pin a claim of `<pluginId>__<step>` runs with (pinned now when it is the work's first run). */
    async pinForRun(member: Member, recordId: string, runStep: string): Promise<Outcome<PluginStepProcedurePin>> {
      const bound = parsePluginRunStep(runStep)
      const rec = readable(member, recordId)
      if (!bound || !rec) return refuse('not-found', PLUGIN_STEP_NOT_FOUND.error, { code: PLUGIN_STEP_NOT_FOUND.code })
      const r = await pinFor(member, rec, bound.pluginId, bound.step)
      return r.ok ? ok(r.value.pin) : r
    },

    /**
     * The step a run-bound token may use (the C4 gate): the installed step,
     * narrowed by the run's pinned version; null when the run is not a plugin
     * step's; false when its pinned version may not run now (stopped, gone).
     */
    async stepOfRun(companyId: string, run: { step: string; procedure: string | null; subject?: AiRunRow['subject'] }): Promise<PluginStep | null | false> {
      const bound = parsePluginRunStep(run.step)
      if (!bound) return null
      const inst = installedStep(companyId, bound.pluginId, bound.step)
      if (!inst) return false
      // A run of a `start: person` step is always the automatic one: nothing that reaches outside.
      // The meeting an `opens_on` run is for has its まとまり now (chosen while it ran): it may still close its own record, and nothing else.
      const handle = companyData.forCompany(companyId)
      const { records } = handle
      const onRecord = run.subject ? handle.aiRuns.recordOf({ subject: run.subject }) : null
      const stands = onRecord === null
        || openingStands(companyId, bound.pluginId, inst.step, records.byIds([onRecord])[0], parseFields(records.states([onRecord])[0]?.fields))
      const ceiling = (s: PluginStep): PluginStep => !stands ? { ...s, tools: s.tools.filter(t => t === 'records'), connectorRoles: [], creates: [], computes: [], programs: [], ...(s.actions ? { actions: s.actions.filter(x => x.startsWith(`${s.for?.type ?? (isArrivalStep(s) ? s.when.about : '')}.`)) } : {}) }
        : s.start === 'person' || inst.step.start === 'person' ? automaticStepCeiling(s) : s
      const pin = parseAiRunProcedure(run.procedure)?.pin
      if (!pin || pin.source !== 'plugin' || pin.version === inst.version) return ceiling(inst.step)
      const pinned = await pinnedVersionStep(companyId, pin, bound.step)
      return pinned === false ? false : ceiling(narrowed(inst.step, pinned))
    },

    /**
     * GET /me/plugin-step-turns — the member's 「AI の番」 of plugin steps:
     * records at a `start: ai_turn` step's state, readable, the member (or
     * whom they cover) its assignee or next actor.
     */
    turns(member: Member): Outcome<{ turns: PluginStepTurn[] }> {
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      // A step started by `when` is never a record's turn: its occurrences are a job's (schema 7).
      const steps: Array<{ pluginId: string; name: string; step: StateStep }> = []
      const byItself: Array<{ pluginId: string; name: string; step: StateStep }> = []
      for (const i of handle.plugins.installs()) {
        if (!i.enabled) continue
        const m = shelf.find(member.companyId, i.pluginId, i.version)?.pkg.manifest
        if (!m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2) continue
        for (const [name, step] of Object.entries(m.steps)) {
          if (!isStateStep(step)) continue
          if (step.start === 'ai_turn') steps.push({ pluginId: i.pluginId, name, step })
          else if (startsByItself(member.companyId, i.pluginId, name, step)) byItself.push({ pluginId: i.pluginId, name, step })
        }
      }
      // 「画面に出す物」 (F20): a step that does not run for this member while their やること is off is not theirs to run.
      const off = (st: { pluginId: string; name: string }) => deps.switchStops?.(member.companyId, member.userId, `${st.pluginId}__${st.name}`) === true
      for (const list of [steps, byItself]) list.splice(0, list.length, ...list.filter(st => !off(st)))
      // Read once for the whole list (the turns are polled): the Skills a set watch takes over (§3 ④).
      const taken = deps.skillsTakenOver?.(member.companyId)
      // A person's step the company starts by itself: the records a meeting asked it for, at its state, the member's.
      const asked: PluginStepTurn[] = []
      for (const st of byItself) {
        for (const recordId of handle.pluginSteps.openRequests(st.pluginId, st.name)) {
          const rec = readable(member, recordId)
          if (!rec || !atStep(rec, st.step) || !isMine(member, rec.fields) || takenBy(member.companyId, recordId, st.pluginId, st.name, taken)
            || !goesOnHere(member, recordId, `${st.pluginId}__${st.name}`, rec.fields)) continue
          asked.push({ recordId, version: rec.version, ...stepView(member.companyId, st.pluginId, st.name, automaticStepCeiling(st.step)), auto: true, ...goesOnFrom(member.companyId, recordId, st) })
        }
      }
      if (steps.length === 0) return ok({ turns: asked.slice(0, TURNS_SHOWN) })
      const ids = turnPeople(member)
      const reader = recordReader(member, handle.scopes.listWithRules())
      const types = [...new Set(steps.map(s => s.step.for.type))]
      const statesWanted = [...new Set(steps.map(s => s.step.for.state))]
      const seen = new Set<string>()
      const rows = ['assignee', 'next_actor']
        .flatMap(field => handle.records.candidates({ types, states: statesWanted, fields: [{ name: field, values: ids }] }, TURNS_SHOWN))
        .filter(r => !seen.has(r.id) && (seen.add(r.id), true) && reader.record(r))
      const states = new Map(handle.records.states(rows.map(r => r.id)).map(s => [s.recordId, s]))
      const arrived = new Map(handle.records.arrivals(rows.map(r => r.id)).map(a => [a.recordId, a]))
      const turns: PluginStepTurn[] = []
      for (const row of rows) {
        const s = states.get(row.id)
        for (const st of steps.filter(x => openingStands(member.companyId, x.pluginId, x.step, row, parseFields(s?.fields)))) {
          if (row.type !== st.step.for.type || (s?.state ?? '') !== st.step.for.state || takenBy(member.companyId, row.id, st.pluginId, st.name, taken)
            || !goesOnHere(member, row.id, `${st.pluginId}__${st.name}`, parseFields(s?.fields)) || handedOver(member.companyId, row.id, st.pluginId, st.name, st.step)) continue
          const pressed = pressedBy(member, arrived.get(row.id), uiAppIn(member.companyId))
          turns.push({ recordId: row.id, version: s?.version ?? 0, ...stepView(member.companyId, st.pluginId, st.name, st.step), ...(pressed ? { pressed: true as const } : {}), ...goesOnFrom(member.companyId, row.id, st) })
        }
      }
      return ok({ turns: [...turns, ...asked].slice(0, TURNS_SHOWN) })
    },

    /**
     * GET /me/plugin-steps/records/:recordId — the steps that apply to a record now (its card's
     * buttons; the app's automatic run reads its step here after the claim): each with the work's
     * pin (null before its first run) and the step it runs (narrowed by the pinned version); and
     * `continuation` — where an automatic run of a person's step prepared something (「続きをする」).
     */
    stepsOn(member: Member, recordId: string): Outcome<{ steps: PluginStepOnRecord[]; continuation: PluginStepContinuationView | null }> {
      if (!companyData.forCompany(member.companyId).records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const rec = readable(member, recordId)
      if (!rec) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const out: PluginStepOnRecord[] = []
      for (const i of companyData.forCompany(member.companyId).plugins.installs()) {
        if (!i.enabled) continue
        const m = shelf.find(member.companyId, i.pluginId, i.version)?.pkg.manifest
        if (!m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2) continue
        for (const [name, step] of Object.entries(m.steps)) {
          if (!atStep(rec, step)) continue
          const on = pinnedOn(member.companyId, recordId, i.pluginId, name, step)
          out.push({ ...stepView(member.companyId, i.pluginId, name, on.step), pin: on.pin })
        }
      }
      return ok({ steps: out, continuation: continuationOf(member, rec) })
    },

    /**
     * The step a correction (「直す」) runs, as `stepsOn` answers it — but whatever state the record is in now: the run it
     * corrects took it on. Null: not installed, or not the member's to read.
     */
    stepToCorrect(member: Member, recordId: string, runStep: string): PluginStepOnRecord | null {
      const bound = parsePluginRunStep(runStep)
      const inst = bound && readable(member, recordId) ? installedStep(member.companyId, bound.pluginId, bound.step) : null
      if (!bound || !inst) return null
      const on = pinnedOn(member.companyId, recordId, bound.pluginId, bound.step, inst.step)
      return { ...stepView(member.companyId, bound.pluginId, bound.step, on.step), pin: on.pin }
    },

    /**
     * POST /me/plugin-steps/records/:recordId/:pluginId/:step/start — a
     * person starts a `start: person` step: the record must be readable and
     * at the step's state. Pins the work's procedure (its first run) and
     * answers it with the step's ceiling; the app opens a consultation with it.
     */
    async startPerson(member: Member, recordId: string, pluginId: string, stepName: string): Promise<Outcome<PluginStepStartView>> {
      if (!companyData.forCompany(member.companyId).records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const rec = readable(member, recordId)
      if (!rec) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const inst = installedStep(member.companyId, pluginId, stepName)
      if (!inst || inst.step.start !== 'person') return refuse('not-found', PLUGIN_STEP_NOT_FOUND.error, { code: PLUGIN_STEP_NOT_FOUND.code })
      if (!atStep(rec, inst.step)) return refuse('conflict', NOT_AT_STEP.error, { code: NOT_AT_STEP.code })
      const pinned = await pinFor(member, rec, pluginId, stepName)
      if (!pinned.ok) return pinned
      return ok({ recordId, version: rec.version, pin: pinned.value.pin, ...stepView(member.companyId, pluginId, stepName, pinned.value.step) })
    },

    /**
     * POST /me/plugin-steps/consultations { conversationId, recordId, pluginId, step } — the
     * member's consultation opened from a person's start (coordinator decision 2026-11-02): its
     * AI keeps the member's ordinary consultation tools, but its plugin power is that step's —
     * the C4 gate treats every token of this consultation like the step's run (its plugin's
     * operations the step allows, its connector roles, narrowed by the pinned version; a company
     * Skill never widens it). For good: a consultation is bound once and never unbound or rebound.
     * Only a `start: person` step whose work was started (pinned) on a record the member reads.
     */
    bindConsultation(member: Member, body: unknown): Outcome<{ bound: true }> {
      const b = typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null
      const conversationId = b?.conversationId
      if (typeof conversationId !== 'string' || conversationId.length === 0 || conversationId.length > 200 || /[\u0000-\u001f\u007f]/.test(conversationId)) { // eslint-disable-line no-control-regex
        return refuse('bad-request', 'conversationId is required (1–200 characters)')
      }
      if (typeof b?.recordId !== 'string' || typeof b.pluginId !== 'string' || typeof b.step !== 'string') return refuse('bad-request', 'recordId, pluginId and step are names')
      const { recordId, pluginId, step } = b as { recordId: string; pluginId: string; step: string }
      const rec = readable(member, recordId)
      if (!rec) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const inst = installedStep(member.companyId, pluginId, step)
      const r = repo(member.companyId)
      if (!inst || inst.step.start !== 'person' || !r.pin(recordId, pluginId, step)) {
        return refuse('not-found', PLUGIN_STEP_NOT_FOUND.error, { code: PLUGIN_STEP_NOT_FOUND.code })
      }
      if (r.bindConsultation({ userId: member.userId, conversationId, recordId, pluginId, step, at: clock.now() })) return ok({ bound: true })
      const was = r.consultationStep(member.userId, conversationId)
      if (was && was.recordId === recordId && was.pluginId === pluginId && was.step === step) return ok({ bound: true })
      return refuse('conflict', 'この相談はもう別の手順のための相談です', { code: 'CONSULTATION_BOUND' })
    },

    /**
     * The member's own consultations bound to `pluginId`'s steps on a record (the door's `runs.list`: a screen's runs),
     * newest first. Only their own: another member's consultation on the same record is never listed.
     */
    personRunsOn(member: Member, recordId: string, pluginId: string, limit: number): Array<{ conversationId: string; step: string }> {
      return repo(member.companyId).consultationsOn(member.userId, recordId, pluginId, limit)
    },

    /**
     * GET /me/plugin-steps/consultations/:conversationId — the step the member's consultation is
     * bound to, with its deliverable folder (the app lets that consultation write only there), or
     * null: not bound, someone else's, another company's — one answer.
     */
    consultationOf(member: Member, conversationId: string): Outcome<{ step: { recordId: string; pluginId: string; step: string; deliverableFolder: string } | null }> {
      if (typeof conversationId !== 'string' || conversationId.length === 0 || conversationId.length > 200) return ok({ step: null })
      const bound = repo(member.companyId).consultationStep(member.userId, conversationId)
      if (!bound) return ok({ step: null })
      const inst = installedStep(member.companyId, bound.pluginId, bound.step)
      // The plugin turned off or gone: the folder from the step's name (writes stay narrow).
      const folder = deliverableFolderOf(bound.step, inst?.step.label ?? bound.step, settingOf(member.companyId, bound.pluginId, bound.step).deliverableFolder)
      return ok({ step: { recordId: bound.recordId, pluginId: bound.pluginId, step: bound.step, deliverableFolder: folder } })
    },

    /**
     * Versions some open work of the company is pinned to (C2's
     * `pinnedVersions`): pins whose record still exists and is not in a final
     * state of its type.
     */
    pinnedVersions(companyId: string, pluginId: string): Array<{ version: string; fingerprint: string }> {
      const handle = companyData.forCompany(companyId)
      const pins = handle.pluginSteps.pluginPins(pluginId)
      if (pins.length === 0) return []
      const recordIds = [...new Set(pins.map(p => p.recordId))]
      const rows = new Map(handle.records.byIds(recordIds).map(r => [r.id, r]))
      const states = new Map(handle.records.states(recordIds).map(s => [s.recordId, s.state ?? '']))
      const types = currentTypes(handle.records)
      const out = new Map<string, { version: string; fingerprint: string }>()
      for (const p of pins) {
        const row = rows.get(p.recordId)
        if (!row || row.removedAt !== null) continue
        if (types.get(row.type)?.definition.final.includes(states.get(p.recordId) ?? '')) continue
        out.set(`${p.version}\n${p.fingerprint}`, { version: p.version, fingerprint: p.fingerprint })
      }
      return [...out.values()]
    },

    /**
     * PUT /plugins/:pluginId/step-skills/:step { skill: name | null } — owner /
     * admin: the company's Skill for an overridable step (null: the plugin's
     * own). The Skill must be on the shared branch. Work already pinned keeps
     * its pin; only work whose first run comes later uses the change.
     */
    async setStepSkill(member: Member, pluginId: string, stepName: string, body: unknown): Promise<Outcome<PluginStepSkillsView>> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const m = installedManifest(member.companyId, pluginId)
      if (!m) return refuse('not-found', PLUGIN_NOT_FOUND.error, { code: PLUGIN_NOT_FOUND.code })
      if (typeof body !== 'object' || body === null || !('skill' in body)) return refuse('bad-request', 'skill is a Skill name or null')
      const skill = (body as { skill: unknown }).skill
      if (skill !== null && typeof skill !== 'string') return refuse('bad-request', 'skill is a Skill name or null')
      if (!stepOf(m, stepName)) return refuse('not-found', PLUGIN_STEP_NOT_FOUND.error, { code: PLUGIN_STEP_NOT_FOUND.code })
      if (skill !== null) {
        const problem = companySkillOverrideProblem(m, stepName, skill)
        if (problem) return refuse('bad-request', problem, { code: 'STEP_NOT_OVERRIDABLE' })
        if (!await deps.skillTree(member.companyId, skill)) return refuse('conflict', STEP_SKILL_MISSING.error, { code: STEP_SKILL_MISSING.code })
        // After the await, in one synchronous stretch with the write: a set watch approved meanwhile is seen (§3 ④).
        if (deps.skillsTakenOver?.(member.companyId).has(skill)) return refuse('conflict', STEP_SKILL_TAKEN_BY_JOB.error, { code: STEP_SKILL_TAKEN_BY_JOB.code })
      }
      repo(member.companyId).setStepSkill(pluginId, stepName, skill, clock.now(), member.userId)
      return stepSkills(member, pluginId)
    },

    /**
     * PUT /plugins/:pluginId/step-settings/:step { autoStart?: boolean, deliverableFolder?: name | null } —
     * owner / admin: how the company runs a step. `autoStart` only for a `start: person` step (400
     * `STEP_NOT_PERSON`; an `ai_turn` step starts by itself already); the folder one folder name
     * (400 `DELIVERABLE_FOLDER_INVALID`), null = from the step's label. A value left out is kept.
     */
    setStepSettings(member: Member, pluginId: string, stepName: string, body: unknown): Outcome<PluginStepSkillsView> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const m = installedManifest(member.companyId, pluginId)
      if (!m) return refuse('not-found', PLUGIN_NOT_FOUND.error, { code: PLUGIN_NOT_FOUND.code })
      const b = typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null
      if (!b || Object.keys(b).some(k => k !== 'autoStart' && k !== 'deliverableFolder') || Object.keys(b).length === 0) {
        return refuse('bad-request', 'autoStart (true / false) and / or deliverableFolder (a folder name or null)')
      }
      if (b.autoStart !== undefined && typeof b.autoStart !== 'boolean') return refuse('bad-request', 'autoStart is true or false')
      const step = stepOf(m, stepName)
      if (!step) return refuse('not-found', PLUGIN_STEP_NOT_FOUND.error, { code: PLUGIN_STEP_NOT_FOUND.code })
      if (b.autoStart === true && step.start !== 'person') {
        return refuse('bad-request', 'この手順はもともと自動で始まります', { code: 'STEP_NOT_PERSON' })
      }
      if (b.deliverableFolder !== undefined && b.deliverableFolder !== null) {
        const problem = deliverableFolderProblem(b.deliverableFolder)
        if (problem) return refuse('bad-request', problem, { code: 'DELIVERABLE_FOLDER_INVALID' })
      }
      // Starting by itself a step whose Skill a set watch takes over: refused (§3 ④; a setting left from before the job).
      if (b.autoStart === true && takenBy(member.companyId, null, pluginId, stepName)) {
        return refuse('conflict', STEP_SKILL_TAKEN_BY_JOB.error, { code: STEP_SKILL_TAKEN_BY_JOB.code })
      }
      const was = settingOf(member.companyId, pluginId, stepName)
      repo(member.companyId).setStepSetting(pluginId, stepName, {
        autoStart: b.autoStart === undefined ? was.autoStart : b.autoStart,
        deliverableFolder: b.deliverableFolder === undefined ? was.deliverableFolder : b.deliverableFolder as string | null,
      }, clock.now(), member.userId)
      return stepSkills(member, pluginId)
    },
  }
  /** A step started by what arrives from outside: one turn per arrival, of its record's assignee (step-arrivals.ts). */
  const arrivals = createStepArrivals({
    ...deps.arrivals, companyData, clock, shelf, arrivalSteps, readable, readsAll, memberOf: (companyId, userId) => deps.memberOf?.(companyId, userId) ?? null, membersOf: companyId => deps.membersOf?.(companyId) ?? [],
    pinForRun: (member, recordId, runStep) => service.pinForRun(member, recordId, runStep), stepToCorrect: (member, recordId, runStep) => service.stepToCorrect(member, recordId, runStep),
    claimRefusal: (member, recordId, runStep) => service.claimRefusal(member, recordId, runStep),
  })
  return { ...service, arrivals }
}

export type PluginStepService = ReturnType<typeof createPluginStepService>
