/**
 * Outside works (`.claude/rules/outside-works.md`; design memo 2026-12-01 §4-2, §5, §8, §11 step 3): one piece of work
 * about **one outside subject** (a thread), of a kind a business plugin declares (`works`). The server pins the
 * work's read and its write to that subject — the AI never names it — and makes the write safe to repeat:
 *
 * - **read**: the declared read call with `{id}` = the subject, through the calls' gate (`plugin-calls.ts` `read`);
 *   the version it returns is kept as the version the next write is made from.
 * - **write**: the declared act with the subject and that version filled in by the server; the AI gives only the
 *   other declared inputs. One write per attempt (`UNIQUE`); its idempotency key is derived from (work, version,
 *   attempt) and **stored with the hash of the inputs before the first send**. The same attempt is never sent again
 *   with other inputs; a lost answer is looked up by the key (the connector's `result`), and when that does not say
 *   "applied" the work stops for a person (`needs_person`) — never a blind re-send.
 * - **stale** (the write's refusal codes the declaration lists): `regenerate` → the work moves to attempt 1 and wants a
 *   new read (a new version, so a new key: "same key, other inputs" never happens); a second stale refusal, or a
 *   `stop` code → stopped, shown. The attempt is stored, so a restart or another PC never loops.
 *
 * Who: a work is made by a person who may use the read call (`who`), and they are its responsible member; only they
 * and their AI read or write it (anyone else: the same 404 as a work that does not exist); owners / admins may look at
 * it and reconcile it. Nothing here names a service.
 */
import { EXTERNAL_ID_RE, PLUGIN_ID_RE, WORK_CONTEXT_ANSWER_MAX, WORK_CONTEXT_IDS_MAX, WORK_READ_SOURCE, type PluginManifest, type PluginStepProcedurePin, type PluginWork, type WorkContextUse } from '../../shared/core/plugin-declaration'
import { contextIdSeen, ownerMatches, workContextIds, workContextLimits, workWhose } from '../../shared/core/plugin-work-context'
import { canonicalJson } from '../../shared/core/fixed-content'
import { OUTSIDE_WORK_CANDIDATES_MAX, OUTSIDE_WORK_HANDOVER_DEFAULT_MINUTES, OUTSIDE_WORK_HANDOVER_MAX_MINUTES, OUTSIDE_WORK_HANDOVER_MIN_MINUTES, mayTakeOutsideWork, readBackups } from '../../shared/core/outside-work-handover'
import { OUTSIDE_WORK_DAILY_CAP_DEFAULT, OUTSIDE_WORK_DAILY_CAP_MAX, OUTSIDE_WORK_DRAFT_WAIT_MS, OUTSIDE_WORK_RUN_LIMIT_MS, OUTSIDE_WORK_RUN_STEP, parseAiRunProcedure } from '../../shared/core/ai-runs'
import { DEFAULT_COMPANY_TIME_ZONE, companyNow, companyTimeMs } from '../../shared/core/calendar'
import { delegation } from '../../shared/core/absences'
import { AI_TURN_BASE_ROUTES } from '../../shared/core/ai-turn-routes'
import type { PluginCallAnswer } from '../../shared/types/plugins'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { OutsideWorkRow, OutsideWorkState, OutsideWriteState } from '../ports/outside-works'
import type { RunSubjects } from '../ports/run-subjects'
import type { Transactions } from '../ports/transactions'
import { hasFullAccess, type Member } from './access'
import { notInStep } from './not-in-step'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import type { CallActor, CallActAnswer, PluginCallService, WorkReadPermit } from './plugin-calls'
import { notActive, type OperationActor } from './plugin-operation-common'
import type { PluginOperationService } from './plugin-operations'
import type { PluginService } from './plugins'
import type { ActivePlugin } from './plugin-service-common'
import { PROCEDURE_UNAVAILABLE } from './procedure-refusals'

const NOT_FOUND = { error: 'この仕事はありません', code: 'WORK_NOT_FOUND' }
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
/** A page of the works list: after `<updatedAt>~<id>` (the last of the page before). */
const WORKS_BEFORE_RE = /^(\d{4}-\d{2}-\d{2}T[0-9:.]{1,20}Z)~([A-Za-z0-9_-]{1,64})$/
const KEY_PREFIX = 'acbw_'

/** What a person or the AI sees of a work. Never a body. */
export type { OutsideWorkRouteView, OutsideWorkView, OutsideWorkWriteShape } from '../../shared/types/outside-works'
import type { OutsideWorkContextShape, OutsideWorkRouteView, OutsideWorkView, OutsideWorkWriteInput, OutsideWorkWriteShape } from '../../shared/types/outside-works'
import { logId, type Fields, type Fixed, type LogFields, type NoFields } from '../lib/error-log'
import type { Role } from '../../shared/core/roles'

export type OutsideWriteAnswer =
  | { outcome: 'drafted'; work: OutsideWorkView }
  | { outcome: 'read-again'; work: OutsideWorkView }
  | { outcome: 'stopped'; work: OutsideWorkView }
  | { outcome: 'unknown'; work: OutsideWorkView }
  | { outcome: 'refused'; code: string | null; work: OutsideWorkView }
  | { outcome: 'rate-limited'; work: OutsideWorkView }

export interface OutsideWorkDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  /** Lower-case hex sha256 of a text (the key's derivation, the inputs' hash). */
  sha256: (text: string) => string
  plugins: Pick<PluginService, 'active' | 'outsideWordsFor'>
  calls: Pick<PluginCallService, 'read' | 'act' | 'lookup'>
  gate: Pick<PluginOperationService['gate'], 'mayRunAt'>
  /** A member's role in the company now (null: not a member). */
  roleOf: (companyId: string, userId: string) => Role | null
  /**
   * Whether a member's app runs their outside works by itself (outside-works.md "From an event to a work"): the
   * company's 「AI に押さなくても仕事を進めさせる」 (`autoRun.enabled`) and, within it, the member's own 「自動で進める」.
   * Only the route view says it; the routing never looks (a work still goes to its member, who can see it).
   */
  autoRunOf?: (companyId: string, userId: string) => 'on' | 'company-off' | 'member-off'
  /** Logs an event the routing could not take (ids only). */
  log?: <W extends string, F extends LogFields = NoFields>(what: Fixed<W>, err: unknown, fields?: Fields<F>) => void
  /** The run core's claim of a work (`aiRuns.claimOutsideWork`; built after this service, so a closure called later). */
  claimRun: (member: Member, body: unknown, appBuild: string | null) => Promise<Outcome<{ run: AiRunView; created: boolean }>>
  /**
   * The run core's fence (`aiRuns.writeFence`; a closure called later): the run is still held at the generation the
   * AI's token carries, its lease live, the whole AI not stopped. Asked before every send of a run's read and after its answer.
   */
  runFence: (member: Member, run: { id: string; generation: number }) => Refusal | null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined)
const KNOWN_STATES: readonly string[] = ['open', 'drafted', 'stopped', 'needs_person', 'closed']
/** Events looked at per route and clock tick (the rest next tick, oldest first). */
export const ROUTE_EVENTS_PER_TICK = 50
/** Works answered per list. */
const LIST_LIMIT = 100
/** The stop code of a work whose draft did not come in time (`OUTSIDE_WORK_DRAFT_WAIT_MS`). */
const DRAFT_WAIT_CODE = 'DRAFT_WAIT_OVER'
/** Why a work's reads around it stopped for good: its read named another person, or none, after one was known. */
const WHOSE_CHANGED = 'WHOSE_CHANGED'
const CONTEXT_BODY_KEYS: readonly string[] = ['id', 'input', 'cursor']
/** What a read hands the AI, measured for the work's limits: the answer as kept (never stored). */
const answerChars = (a: PluginCallAnswer) => JSON.stringify({ data: a.data, items: a.items, next: a.next, cite: a.cite }).length

function statusOf(w: OutsideWorkRow): string {
  switch (w.state) {
    case 'open': return w.seenVersion ? '下書きを作れます' : w.attempt > 0 ? '相手の側で動いたため、読み直してから作り直します' : '読んでから下書きを作ります'
    case 'drafted': return '下書きを作りました（送るのは人です）'
    case 'stopped':
      return w.stopCode === 'moved-again' ? '問い合わせが動き続けているため止めました'
        : `相手の側で問い合わせが動いたため止めました（${w.stopCode ?? '理由不明'}）`
    case 'needs_person': return w.stopCode === 'unknown-result'
      ? '下書きが作れたか分かりません。相手の側で確かめてから「確かめる」を押してください'
      : w.stopCode === 'TIME_LIMIT' ? 'AI の時間（15分）が来たため止めました。人が確かめてください'
        : w.stopCode === DRAFT_WAIT_CODE ? '届いてから30分のうちに下書きができなかったため、人に回しました。人が返事を書いてください'
        : w.stopCode === 'AI_LEFT_IT' ? 'AI は下書きを残しませんでした。人が確かめてください'
          : w.stopCode === 'AI_RUN_STOPPED' ? 'AI が途中で止まりました。人が確かめてください'
            : `相手に断られました（${w.stopCode ?? '理由不明'}）。人が確かめてください`
    case 'closed': return '人が片付けました'
    default: return '止まっています'
  }
}

export function createOutsideWorks(deps: OutsideWorkDeps) {
  const { companyData, clock, ids, transactions, sha256, plugins, calls, gate, roleOf, log } = deps

  const viewOf = (w: OutsideWorkRow, label: string): OutsideWorkView => ({
    id: w.id, pluginId: w.pluginId, work: w.work, label, subject: w.subject, responsibleUserId: w.responsibleUserId,
    state: KNOWN_STATES.includes(w.state) ? w.state : 'stopped', stopCode: w.stopCode, status: statusOf(w), attempt: w.attempt,
    readyToWrite: w.state === 'open' && w.seenVersion !== null, createdAt: w.createdAt, updatedAt: w.updatedAt,
    startedBy: w.eventId ? 'event' : 'person', closedBy: w.closedBy, closedAt: w.closedAt,
    ...(w.candidates ? { handover: true, takenRank: w.takenRank ?? null, takenAt: w.takenAt ?? null } : {}),
  })

  /** The work and its declared kind, if this member may act on it (its responsible member, or their AI). */
  /** The write's inputs as the work's AI may fill them, from the combined declaration (null: no such act call). */
  function writeShapeOf(kind: PluginWork, manifest: PluginManifest): OutsideWorkWriteShape | null {
    const call = own(manifest.calls, kind.write)
    if (!call || call.kind !== 'act') return null
    const inputs: OutsideWorkWriteInput[] = []
    for (const [name, rule] of Object.entries(call.inputs)) {
      // `combineUse` allows no other id input than these two; an id left here would be one the AI could aim.
      if (name === kind.subject || name === kind.versionInput || rule.kind === 'id') continue
      inputs.push({
        name, label: rule.label, kind: rule.kind, required: rule.required,
        ...(rule.kind === 'text' && rule.choices ? { choices: [...rule.choices] } : {}),
        ...(rule.kind === 'number' && rule.min !== undefined ? { min: rule.min } : {}),
        ...(rule.kind === 'number' && rule.max !== undefined ? { max: rule.max } : {}),
      })
    }
    return { inputs }
  }

  async function workFor(member: Member, workId: string, mayLook = false):
    Promise<{ ok: true; w: OutsideWorkRow; kind: PluginWork; plugin: ActivePlugin } | { ok: false; refusal: ReturnType<typeof refuse> }> {
    const w = typeof workId === 'string' && ID_RE.test(workId) ? companyData.forCompany(member.companyId).outsideWorks.work(workId) : null
    const allowed = w && (w.responsibleUserId === member.userId || (mayLook && hasFullAccess(member.role)))
    if (!w || !allowed) return { ok: false, refusal: refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code }) }
    const active = await plugins.active(member.companyId, w.pluginId, { collectingFacts: mayLook })
    if (!active.ok) return { ok: false, refusal: notActive(active.problem, plugins.outsideWordsFor(member.companyId, w.pluginId)) }
    const kind = own(active.plugin.manifest.works, w.work)
    if (!kind) return { ok: false, refusal: refuse('conflict', 'この仕事の種類は、いまの業務の版にありません', { code: 'WORK_KIND_GONE' }) }
    // Started on one outside account: after a new connection the same ids may name something else there.
    if (active.plugin.connectionId !== w.connectionId) return { ok: false, refusal: refuse('conflict', 'つなぎ先が新しくなったため、この仕事は続けられません', { code: 'WORK_CONNECTION_CHANGED' }) }
    return { ok: true, w, kind, plugin: active.plugin }
  }

  const labelOf = (kind: PluginWork) => kind.label
  const keyOf = (workId: string, version: string, attempt: number) => `${KEY_PREFIX}${sha256(`${workId}.${version}.${attempt}`).slice(0, 48)}`

  function move(companyId: string, w: OutsideWorkRow, to: { state: OutsideWorkState; attempt?: number; stopCode?: string | null; seenVersion?: string | null }) {
    return companyData.forCompany(companyId).outsideWorks.changeWork(w.id, { state: w.state, attempt: w.attempt }, to, clock.now())
  }

  /** Settle a write whose answer was lost: applied only when the service says so; otherwise the work waits for a person. */
  async function settleUnknown(companyId: string, w: OutsideWorkRow, key: string): Promise<'applied' | 'unknown'> {
    const store = companyData.forCompany(companyId).outsideWorks
    const found = await calls.lookup(companyId, w.pluginId, key)
    const at = clock.now()
    if (found === 'applied') {
      transactions.run(() => {
        store.settleWrite(key, 'applied', null, at)
        store.changeWork(w.id, { state: w.state, attempt: w.attempt }, { state: 'drafted', stopCode: null }, at)
      })
      return 'applied'
    }
    settleAsUnknown(companyId, w, key, found === 'not_found' ? 'not-found' : found)
    return 'unknown'
  }

  /** A write whose result is not known goes to a person (`unknown-result`), with why; never sent again. */
  function settleAsUnknown(companyId: string, w: OutsideWorkRow, key: string, code: string | null): void {
    const store = companyData.forCompany(companyId).outsideWorks
    const at = clock.now()
    transactions.run(() => {
      store.settleWrite(key, 'unknown', code, at)
      store.changeWork(w.id, { state: w.state, attempt: w.attempt }, { state: 'needs_person', stopCode: 'unknown-result' }, at)
    })
  }

  /** The member may be responsible for a kind's works: a member now, allowed the kind's read (its `who`, as a person). */
  function responsibleAllowed(companyId: string, pluginId: string, manifest: PluginManifest, kind: PluginWork, userId: string): boolean {
    const role = roleOf(companyId, userId)
    const read = own(manifest.calls, kind.read)
    if (role === null || !read) return false
    // The member reads it and their AI works it: both must be allowed.
    const member = { companyId, userId, role }
    return gate.mayRunAt(member, { kind: 'human' }, read.who, {}, '', { pluginId, recordId: null })
      && gate.mayRunAt(member, { kind: 'ai' }, read.who, {}, '', { pluginId, recordId: null })
  }

  async function routeProblem(companyId: string, pluginId: string, work: string, route: { enabled: boolean; responsibleUserId: string; dailyCap: number; backupUserIds?: string[] } | null): Promise<OutsideWorkRouteView['problem']> {
    if (!route) return 'not-set'
    if (!route.enabled) return 'off'
    const active = await plugins.active(companyId, pluginId)
    if (!active.ok) return 'plugin-not-running'
    const kind = own(active.plugin.manifest.works, work)
    if (!kind || !responsibleAllowed(companyId, pluginId, active.plugin.manifest, kind, route.responsibleUserId)) return 'responsible-not-allowed'
    if ((route.backupUserIds ?? []).some(b => !responsibleAllowed(companyId, pluginId, active.plugin.manifest, kind, b))) return 'backup-not-allowed'
    // The responsible member's app starts nothing by itself: the works wait for a person (client claims.ts `autoTurnSettings`).
    const autoRun = deps.autoRunOf?.(companyId, route.responsibleUserId) ?? 'on'
    if (autoRun === 'company-off') return 'auto-run-company-off'
    if (autoRun === 'member-off') return 'auto-run-member-off'
    // The connector's events list could not be read last time (nothing new comes in until it can).
    if (companyData.forCompany(companyId).webhooks.pollFailing(active.plugin.connectorId, active.plugin.connectionId)) return 'poll-failed'
    return capReached(companyId, pluginId, work, route) ? 'daily-cap-reached' : null
  }

  /** Where the company day began (company time), as an instant: the day's cap counts from there. */
  function dayStart(): string {
    const day = companyNow(clock.nowMs(), DEFAULT_COMPANY_TIME_ZONE).slice(0, 10)
    return new Date(companyTimeMs(`${day}T00:00`, DEFAULT_COMPANY_TIME_ZONE)).toISOString()
  }
  const madeToday = (companyId: string, pluginId: string, work: string) => companyData.forCompany(companyId).outsideWorks.eventWorksSince(pluginId, work, dayStart())
  function capReached(companyId: string, pluginId: string, work: string, route: { dailyCap?: number }): boolean {
    return madeToday(companyId, pluginId, work) >= (route.dailyCap ?? OUTSIDE_WORK_DAILY_CAP_DEFAULT)
  }

  /** A run past its hard limit (first claim + `OUTSIDE_WORK_RUN_LIMIT_MS`). */
  function overdue(companyId: string, runId: string): boolean {
    const run = companyData.forCompany(companyId).aiRuns.byId(runId)
    return !!run && Date.parse(run.createdAt) + OUTSIDE_WORK_RUN_LIMIT_MS <= clock.nowMs()
  }
  /** The time limit ended it: the work waits for a person (`TIME_LIMIT`), from open only (a draft left stays drafted). */
  /**
   * An open work goes to a person with why (a compare-and-set on `open`) — never while its draft is being sent: that
   * write settles the work itself (drafted, or a person reconciles). A run still holding it is stopped by its next renew.
   */
  function toPerson(companyId: string, workId: string, stopCode: string): boolean {
    const store = companyData.forCompany(companyId).outsideWorks
    const w = store.work(workId)
    if (!w || w.state !== 'open' || store.latestWrite(w.id)?.state === 'pending') return false
    return store.changeWork(w.id, { state: 'open', attempt: w.attempt }, { state: 'needs_person', stopCode }, clock.now())
  }
  const endForTime = (companyId: string, workId: string) => { toPerson(companyId, workId, 'TIME_LIMIT') }
  const TIME_LIMIT = () => refuse('conflict', 'AI の時間（15分）が来たため止めました', { code: 'WORK_TIME_LIMIT' })

  /** An event's work whose draft's wait is over (made `OUTSIDE_WORK_DRAFT_WAIT_MS` ago or more). A person's work never. */
  const draftWaitOver = (w: OutsideWorkRow) => w.eventId !== null && clock.nowMs() - Date.parse(w.createdAt) >= OUTSIDE_WORK_DRAFT_WAIT_MS
  /**
   * Its draft did not come in time. An untaken work of the handover goes to the first candidate who counts now (not
   * absent today, still allowed — owner decision 2026-12-04), taken at that rank in the same transaction, so it never
   * waits with a member who is away; when none counts (or the plugin does not run) it stays with its first candidate.
   */
  async function giveUp(companyId: string, workId: string): Promise<void> {
    const store = companyData.forCompany(companyId).outsideWorks
    const w = store.work(workId)
    let to: { userId: string; rank: number } | null = null
    if (w && untaken(w) && w.state === 'open') {
      const active = await plugins.active(companyId, w.pluginId)
      const kind = active.ok ? own(active.plugin.manifest.works, w.work) : undefined
      if (active.ok && kind) {
        const counts = eligibleNow(companyId, w, active.plugin.manifest, kind)
        const i = (w.candidates ?? []).findIndex(counts)
        if (i > 0) to = { userId: (w.candidates ?? [])[i], rank: i + 1 }
      }
    }
    transactions.run(() => {
      const now = store.work(workId)
      if (to && now && untaken(now) && now.state === 'open') store.take(workId, to.userId, to.rank, clock.now())
      toPerson(companyId, workId, DRAFT_WAIT_CODE)
    })
  }
  const DRAFT_WAIT = () => refuse('conflict', '届いてから30分のうちに下書きができなかったため、人に回しました', { code: 'WORK_DRAFT_WAIT_OVER' })

  /**
   * The AI's run is this work's own run on its responsible member's PC (outside-works.md "The responsible member's PC"): only
   * then may a run-bound call reach the connector (any other run is refused by the calls' step gate, as before).
   */
  function ownRun(member: Member, actor: CallActor, workId: string): boolean {
    const run = actor.kind === 'ai' && actor.runId ? companyData.forCompany(member.companyId).aiRuns.byId(actor.runId) : null
    return !!run && run.userId === member.userId && run.subject.kind === 'outside-work' && run.subject.id === workId
      && run.step === OUTSIDE_WORK_RUN_STEP && run.state === 'running' && run.claimExpiresAt !== null && Date.parse(run.claimExpiresAt) > clock.nowMs()
  }

  /** A work its responsible member's PC may run now: started by an event, open, theirs, on the connection, the read allowed. */
  async function runnable(member: Member, workId: string): Promise<{ ok: true; w: OutsideWorkRow; kind: PluginWork; plugin: ActivePlugin } | { ok: false; refusal: ReturnType<typeof refuse> }> {
    const found = await workFor(member, workId)
    if (!found.ok) return found
    const { w, kind } = found
    if (w.eventId === null) return { ok: false, refusal: refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code }) }
    if (w.state !== 'open') return { ok: false, refusal: refuse('conflict', statusOf(w), { code: 'WORK_NOT_OPEN', state: w.state }) }
    if (!responsibleAllowed(member.companyId, w.pluginId, found.plugin.manifest, kind, member.userId)) {
      return { ok: false, refusal: refuse('forbidden', 'この仕事を進める権限がありません', { code: 'NOT_ALLOWED' }) }
    }
    return found
  }

  /**
   * The procedure a run of the work is pinned to (outside-works.md "The procedure"): the business plugin installed at
   * its first claim. A later claim of the same run keeps that pin, and runs only while it is still the installed
   * version: a work is short, so an older version is never kept for it — it waits for a person instead.
   */
  function procedurePin(companyId: string, workId: string, kind: PluginWork, plugin: ActivePlugin): Outcome<PluginStepProcedurePin | null> {
    const installed: PluginStepProcedurePin = { source: 'plugin', pluginId: plugin.pluginId, version: plugin.version, fingerprint: plugin.businessFingerprint }
    // A claim again of a run that already ran: only on the very version it first ran on (with its procedure or
    // without), whatever the installed version declares now — checked before anything else.
    const open = companyData.forCompany(companyId).aiRuns.runsOf({ kind: 'outside-work', id: workId }).find(r => r.closedAt === null)
    const before = open ? parseAiRunProcedure(open.procedure) : null
    if (before) {
      const kept = before.pin ?? null
      const ranOn = before.plugins.find(p => p.id === plugin.pluginId)?.version
      const moved = kept
        ? kept.source !== 'plugin' || kept.pluginId !== installed.pluginId || kept.version !== installed.version || kept.fingerprint !== installed.fingerprint
        : ranOn !== plugin.version || kind.procedure !== undefined
      // The business plugin and its connector the run first ran on (outside-works.md "Reads around a work"): a
      // connector chosen meanwhile changes what a call's path and fields mean.
      const usesMoved = before.uses !== undefined && (before.uses.pluginId !== plugin.pluginId || before.uses.fingerprint !== plugin.fingerprint)
      if (moved || usesMoved) return refuse('conflict', PROCEDURE_UNAVAILABLE.error, { code: PROCEDURE_UNAVAILABLE.code })
    }
    return ok(kind.procedure === undefined ? null : installed)
  }

  /** The business plugin and connector (`<business>+<connector>` fingerprints) the work's run runs on; null: a run claimed before 2026-12-05. */
  function pinnedUses(companyId: string, runId: string): string | null {
    const run = companyData.forCompany(companyId).aiRuns.byId(runId)
    return parseAiRunProcedure(run?.procedure ?? null)?.uses?.fingerprint ?? null
  }

  /** Synchronously (no await): the installs are still the packages and connection `plugin` was built from. */
  function installsSame(companyId: string, plugin: ActivePlugin): boolean {
    const repo = companyData.forCompany(companyId).plugins
    const b = repo.install(plugin.pluginId)
    const c = repo.install(plugin.connectorId)
    return !!b && !!c && b.enabled && c.enabled && `${b.fingerprint}+${c.fingerprint}` === plugin.fingerprint && c.connectionId === plugin.connectionId
  }

  /** The run the AI's token is bound to is still held at the generation the token carries (`aiRuns.writeFence`). */
  function runHeld(member: Member, actor: CallActor): boolean {
    return actor.kind === 'ai' && !!actor.runId && typeof actor.runGeneration === 'number'
      && deps.runFence(member, { id: actor.runId, generation: actor.runGeneration }) === null
  }

  /**
   * The work's own checks, synchronous (memo §5-2 steps 2–3, 8, 9): asked before every send, right before the request
   * leaves (after the key) and after the answer. `at.whose` (the reads around it): the person known when it began,
   * and the reads not stopped since. `pinned`: the run's plugins (null: none to compare). Null: nothing moved.
   */
  function workMoved(
    member: Member, actor: CallActor, at: { id: string; attempt: number; generation: number; whose?: string | null }, plugin: ActivePlugin, pinned: string | null,
    who: { call: string[]; asPerson: boolean } | null,
  ): string | null {
    // Still a member, the records on, and still allowed the call (a role taken away while the key was revealed).
    const role = roleOf(member.companyId, member.userId)
    if (role === null) return 'not-member'
    if (!companyData.forCompany(member.companyId).records.settings().enabled) return 'records-off'
    if (who && !gate.mayRunAt({ ...member, role }, who.asPerson ? { kind: 'human' } : actor, who.call, {}, '', { pluginId: plugin.pluginId, recordId: null })) return 'not-allowed'
    const w = companyData.forCompany(member.companyId).outsideWorks.work(at.id)
    if (!w || w.state !== 'open' || w.attempt !== at.attempt || w.responsibleUserId !== member.userId || w.connectionId !== plugin.connectionId) return 'work-moved'
    if ((w.contextGeneration ?? 0) !== at.generation) return 'generation-moved'
    if (at.whose !== undefined && (w.contextStop || (w.whoseRef ?? null) !== at.whose)) return 'whose-changed'
    if (draftWaitOver(w)) return 'draft-wait-over'
    if (pinned !== null && (pinned !== plugin.fingerprint || !installsSame(member.companyId, plugin))) return 'plugin-changed'
    if (actor.kind === 'ai' && actor.runId) {
      if (!ownRun(member, actor, w.id) || overdue(member.companyId, actor.runId) || !runHeld(member, actor)) return 'run-moved'
    }
    return null
  }

  /** Reads of one work at a time (its read and the reads around it), in this process (one server process, as `inFlight`). */
  const reading = new Set<string>()
  const CONTEXT_BUSY = () => refuse('conflict', 'この仕事のほかの読み込みが終わってから読んでください', { code: 'CONTEXT_BUSY' })
  const CONTEXT_LIMIT = () => refuse('rate-limited', 'この仕事で読める回数・量の上限に来ました。手元の情報で下書きを書くか、人に回してください', { code: 'CONTEXT_LIMIT' })
  const PLUGIN_MOVED = () => refuse('conflict', PROCEDURE_UNAVAILABLE.error, { code: PROCEDURE_UNAVAILABLE.code })

  /**
   * The reads around a kind of work as its AI's tools are built from them (the claim's answer), from the declaration the
   * run is pinned to — never from an outside answer. A person's read takes nothing (`whose`) or one id (`from`); a read
   * about nobody its declared inputs.
   */
  function contextShapeOf(kind: PluginWork, manifest: PluginManifest): OutsideWorkContextShape[] | null {
    if (!kind.context) return null
    const out: OutsideWorkContextShape[] = []
    for (const [name, use] of Object.entries(kind.context)) {
      if (use.kind !== 'free') { out.push({ name, label: use.label, kind: use.kind, inputs: [], cursor: false }); continue }
      const call = own(manifest.calls, use.call)
      const listing = call?.kind === 'document' && (use.part === 'list' || use.part === 'search') ? call[use.part] ?? null : null
      const request = call?.kind === 'read' ? call : call?.kind === 'document' && use.part === 'page' ? call.page : listing
      if (!request) return null
      out.push({
        name, label: use.label, kind: 'free', cursor: listing?.cursor != null,
        inputs: Object.entries(request.inputs).map(([n, rule]) => ({
          name: n, label: rule.label, kind: rule.kind, required: rule.required,
          ...(rule.kind === 'text' && rule.choices ? { choices: [...rule.choices] } : {}),
          ...(rule.kind === 'number' && rule.min !== undefined ? { min: rule.min } : {}),
          ...(rule.kind === 'number' && rule.max !== undefined ? { max: rule.max } : {}),
        })),
      })
    }
    return out
  }

  /**
   * A work of the handover is read and written only by whoever took it, through their own live run: never before it is
   * taken (its first candidate is its responsible member until then, but has not taken it), never by hand.
   */
  function handedRefusal(member: Member, actor: CallActor, w: OutsideWorkRow): Refusal | null {
    if (!w.candidates) return null
    // A run of it exists only once it was taken (the take is in the claim's transaction), so its own live run is enough.
    return ownRun(member, actor, w.id) ? null : notInStep()
  }

  /** A work with candidates no one has taken yet (the handover): only the claim may take it, once. */
  const untaken = (w: OutsideWorkRow) => Array.isArray(w.candidates) && w.candidates.length > 0 && !w.takenAt

  /**
   * Whether `me` may take an untaken work now and at which rank (outside-works.md "The handover"): the candidates that
   * count are those not absent today (「代わりの人」, the company day of now — `coverOf` of anyone, a stopped cover too)
   * and still allowed the kind's read as a person and as their AI. `shared/core/outside-work-handover.ts` decides.
   */
  function takeAsk(companyId: string, w: OutsideWorkRow, me: string, manifest: PluginManifest, kind: PluginWork): { may: boolean; rank: number | null } {
    return mayTakeOutsideWork({
      candidates: w.candidates ?? [], createdAtMs: Date.parse(w.createdAt), handoverMinutes: w.handoverMinutes ?? OUTSIDE_WORK_HANDOVER_DEFAULT_MINUTES,
      eligible: eligibleNow(companyId, w, manifest, kind), me, nowMs: clock.nowMs(),
    })
  }

  /** Whether a candidate counts now: not absent today (the company day of now), still allowed the kind's read. */
  function eligibleNow(companyId: string, w: OutsideWorkRow, manifest: PluginManifest, kind: PluginWork): (userId: string) => boolean {
    const today = companyNow(clock.nowMs(), DEFAULT_COMPANY_TIME_ZONE).slice(0, 10)
    const away = delegation(companyData.forCompany(companyId).tasks.absencesFrom(today), today)
    return u => away.coverOf(u) === null && responsibleAllowed(companyId, w.pluginId, manifest, kind, u)
  }

  /**
   * A work this member's PC may run now: their own (`runnable`), or an untaken one of the handover they may take now —
   * checked here for the turns list and the claim only; reading and writing stay with whoever took it.
   */
  async function takeable(member: Member, workId: string): Promise<{ ok: true; w: OutsideWorkRow; kind: PluginWork; plugin: ActivePlugin } | { ok: false; refusal: ReturnType<typeof refuse> }> {
    const w = typeof workId === 'string' && ID_RE.test(workId) ? companyData.forCompany(member.companyId).outsideWorks.work(workId) : null
    if (!w || !untaken(w)) return runnable(member, workId)
    const missing = { ok: false as const, refusal: refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code }) }
    if (w.eventId === null || !(w.candidates ?? []).includes(member.userId)) return missing
    if (w.state !== 'open') return { ok: false, refusal: refuse('conflict', statusOf(w), { code: 'WORK_NOT_OPEN', state: w.state }) }
    const active = await plugins.active(member.companyId, w.pluginId)
    if (!active.ok) return { ok: false, refusal: notActive(active.problem, plugins.outsideWordsFor(member.companyId, w.pluginId)) }
    const kind = own(active.plugin.manifest.works, w.work)
    if (!kind) return { ok: false, refusal: refuse('conflict', 'この仕事の種類は、いまの業務の版にありません', { code: 'WORK_KIND_GONE' }) }
    if (active.plugin.connectionId !== w.connectionId) return { ok: false, refusal: refuse('conflict', 'つなぎ先が新しくなったため、この仕事は続けられません', { code: 'WORK_CONNECTION_CHANGED' }) }
    // Not yet theirs to take (an earlier candidate may still): the same answer as a work that is not theirs.
    if (!takeAsk(member.companyId, w, member.userId, active.plugin.manifest, kind).may) return missing
    return { ok: true, w, kind, plugin: active.plugin }
  }

  /** Whether a run of the work may be claimed now (none, or one left: lease over, its retry time come). */
  function claimableNow(companyId: string, workId: string): boolean {
    const nowMs = clock.nowMs()
    for (const r of companyData.forCompany(companyId).aiRuns.runsOf({ kind: 'outside-work', id: workId })) {
      if (r.closedAt !== null) return false
      if (r.state === 'running' && r.claimExpiresAt !== null && Date.parse(r.claimExpiresAt) > nowMs) return false
      if (r.state === 'retry_later' && r.retryAt !== null && Date.parse(r.retryAt) > nowMs) return false
      if (r.state === 'waiting_setup' || r.state === 'waiting_person' || r.state === 'waiting_reconcile') return false
    }
    return true
  }

  /** A run's end that leaves the work open hands it to a person (never run again by itself). */
  const RUN_ENDS: readonly string[] = ['done', 'waiting_setup', 'waiting_person', 'waiting_reconcile']
  const WORK_GONE = () => refuse('conflict', 'この仕事はもう進められません', { code: 'WORK_NOT_OPEN' })

  const runSubjects: RunSubjects<Refusal> = {
    async resolve(member, subject, step) {
      if (subject.kind !== 'outside-work' || step !== OUTSIDE_WORK_RUN_STEP) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      const found = await takeable(member as Member, subject.id)
      if (!found.ok) return found.refusal
      // Its run left past the time limit (the PC closed in the middle): the work goes to a person, never run again.
      // Past the draft's wait: no run starts (the sweep would hand it to a person anyway; a claim right after must not slip in).
      if (draftWaitOver(found.w)) {
        await giveUp(member.companyId, subject.id)
        return DRAFT_WAIT()
      }
      const left = companyData.forCompany(member.companyId).aiRuns.runsOf({ kind: 'outside-work', id: subject.id }).find(r => r.closedAt === null)
      if (left && overdue(member.companyId, left.id)) {
        endForTime(member.companyId, subject.id)
        return TIME_LIMIT()
      }
      const pin = procedurePin(member.companyId, subject.id, found.kind, found.plugin)
      return pin.ok ? ok({ pin: pin.value, uses: { pluginId: found.plugin.pluginId, fingerprint: found.plugin.fingerprint } }) : pin
    },
    claiming(member, subject) {
      // First in the claim's transaction (the handover): a work another member took meanwhile is not theirs — the same
      // answer as a work that does not exist, before any run is looked at; past the draft's wait no run starts.
      if (subject.kind !== 'outside-work') return null
      const w = companyData.forCompany(member.companyId).outsideWorks.work(subject.id)
      if (!w || !w.candidates) return null
      if (w.takenAt ? w.responsibleUserId !== member.userId : !w.candidates.includes(member.userId)) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      if (w.state !== 'open') return WORK_GONE()
      if (draftWaitOver(w)) return DRAFT_WAIT()
      return null
    },
    claimed(member, run) {
      // In the claim's transaction: still open and theirs (closed by a person, or drafted, meanwhile → the claim rolls back).
      const handle = companyData.forCompany(member.companyId)
      // The handover: the first candidate to claim takes the work, once, at their rank — with the run, in one
      // transaction (a compare-and-set on taken_at IS NULL; the table's trigger refuses any other change).
      const before = handle.outsideWorks.work(run.subject.id)
      if (before && untaken(before)) {
        const rank = (before.candidates ?? []).indexOf(member.userId) + 1
        if (rank === 0 || !handle.outsideWorks.take(before.id, member.userId, rank, clock.now())) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      }
      const w = handle.outsideWorks.work(run.subject.id)
      // A work one run already ended is a person's now (never run again by itself), whatever its state says.
      const ended = handle.aiRuns.runsOf({ kind: 'outside-work', id: run.subject.id }).some(r => r.id !== run.id && r.closedAt !== null)
      return w && w.state === 'open' && w.responsibleUserId === member.userId && !ended ? null : WORK_GONE()
    },
    finishing(member, run) {
      // A run that ended with the work still open (nothing drafted, or stopped): a person looks; it never runs again by itself.
      if (!RUN_ENDS.includes(run.state)) return null
      const store = companyData.forCompany(member.companyId).outsideWorks
      const w = store.work(run.subject.id)
      // Never while its draft is being sent: that write settles the work itself (drafted, or a person reconciles).
      if (w && w.state === 'open' && store.latestWrite(w.id)?.state !== 'pending') {
        const code = companyData.forCompany(member.companyId).aiRuns.byId(run.id)?.failureCode === 'TIME_LIMIT' || overdue(member.companyId, run.id) ? 'TIME_LIMIT'
          : run.state === 'done' ? 'AI_LEFT_IT' : 'AI_RUN_STOPPED'
        store.changeWork(w.id, { state: 'open', attempt: w.attempt }, { state: 'needs_person', stopCode: code }, clock.now())
      }
      return null
    },
    routeRefusal(member, run, route, params) {
      if (run.step !== OUTSIDE_WORK_RUN_STEP) return notInStep()
      if (overdue(member.companyId, run.id)) {
        endForTime(member.companyId, run.subject.id)
        return notInStep()
      }
      if ((AI_TURN_BASE_ROUTES as readonly string[]).includes(route)) return null
      const own = (route === 'POST /outside-works/:workId/read' || route === 'POST /outside-works/:workId/write' || route === 'POST /outside-works/:workId/context/:name')
        && params.workId === run.subject.id
      if (!own) return notInStep()
      const w = companyData.forCompany(member.companyId).outsideWorks.work(run.subject.id)
      return w && w.responsibleUserId === member.userId ? null : notInStep()
    },
    renewRefusal(member, run) {
      if (overdue(member.companyId, run.id)) {
        endForTime(member.companyId, run.subject.id)
        return TIME_LIMIT()
      }
      // Closed or stopped by a person meanwhile: the app stops its AI.
      const w = companyData.forCompany(member.companyId).outsideWorks.work(run.subject.id)
      return w && w.responsibleUserId === member.userId && (w.state === 'open' || w.state === 'drafted') ? null : WORK_GONE()
    },
    hides(member, run) {
      const w = companyData.forCompany(member.companyId).outsideWorks.work(run.subject.id)
      return !w || w.responsibleUserId !== member.userId
    },
    bindsTokens(run) { return run.subject.kind === 'outside-work' && run.step === OUTSIDE_WORK_RUN_STEP },
    afterDone() { /* the work's state moved in the finish (`finishing`) */ },
    afterFailed() { /* the work's state moved in the finish (`finishing`) */ },
  }

  /** Writes being sent by this process now (a pending write not in here was left by a stopped server). */
  const inFlight = new Set<string>()

  const fresh = (companyId: string, id: string) => companyData.forCompany(companyId).outsideWorks.work(id) as OutsideWorkRow

  /** Another person, or none, named by an answer of the work's read once one is known: its reads around it stop for good (D5). */
  function stopIfAnotherPerson(companyId: string, workId: string, kind: PluginWork, data: Record<string, unknown>): void {
    const store = companyData.forCompany(companyId).outsideWorks
    transactions.run(() => {
      const now = store.work(workId)
      if (!now || now.contextStop || !now.whoseRef) return
      if (workWhose(kind, data as Parameters<typeof workWhose>[1]) !== now.whoseRef) store.stopContext(workId, WHOSE_CHANGED)
    })
  }

  /**
   * After the work's read (memo §5-3, owner decision D5), in one transaction: whose work it is is taken from the answer
   * once; an answer naming another person, or none, after one was known stops the reads around it for good
   * (`context_stop`, the ids gone — never undone by a later read or a restart); otherwise the ids the declaration's
   * `id_from` names in this answer are remembered under the read's generation. Only while that generation is current.
   */
  function settleWhose(companyId: string, w: OutsideWorkRow, kind: PluginWork, generation: number, data: Record<string, unknown>): void {
    const store = companyData.forCompany(companyId).outsideWorks
    transactions.run(() => {
      const now = store.work(w.id)
      if (!now || now.state !== 'open' || now.attempt !== w.attempt || (now.contextGeneration ?? 0) !== generation || now.contextStop) return
      const named = workWhose(kind, data as Parameters<typeof workWhose>[1])
      const known = now.whoseRef ?? null
      if (known === null) {
        if (named === null || !store.setWhose(w.id, generation, named)) return
      } else if (named !== known) {
        store.stopContext(w.id, WHOSE_CHANGED)
        return
      }
      store.addContextIds(w.id, generation, workContextIds(kind, WORK_READ_SOURCE, data as Parameters<typeof workContextIds>[2], known ?? named), WORK_CONTEXT_IDS_MAX)
    })
  }

  return {
    /** A person starts a work about one subject (later: an event starts it). They must be allowed the read call. */
    async create(member: Member, pluginId: string, body: unknown): Promise<Outcome<OutsideWorkView>> {
      if (!isObj(body) || typeof body.work !== 'string' || typeof body.subject !== 'string') return refuse('bad-request', 'Body: { work, subject }')
      if (!EXTERNAL_ID_RE.test(body.subject)) return refuse('bad-request', 'subject は外の番号です', { code: 'WORK_SUBJECT_INVALID' })
      const active = await plugins.active(member.companyId, pluginId)
      if (!active.ok) return notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId))
      const kind = own(active.plugin.manifest.works, body.work)
      if (!kind) return refuse('not-found', 'この仕事の種類はありません', { code: 'WORK_KIND_NOT_FOUND' })
      const read = own(active.plugin.manifest.calls, kind.read)
      const person: OperationActor = { kind: 'human' }
      if (!read || !gate.mayRunAt(member, person, read.who, {}, '', { pluginId, recordId: null })) {
        return refuse('forbidden', 'この仕事を始める権限がありません', { code: 'NOT_ALLOWED' })
      }
      // A thread an event already opened a work for is that work's (no second draft for one thread).
      const opened = companyData.forCompany(member.companyId).outsideWorks.openEventWorkAbout(pluginId, body.work, body.subject, active.plugin.connectionId)
      if (opened) {
        return refuse('conflict', 'この問い合わせには、届いた知らせから始まった仕事がもうあります。そちらで進めてください', { code: 'WORK_ALREADY_OPEN', workId: opened.id })
      }
      const at = clock.now()
      const row: OutsideWorkRow = {
        id: ids.newId(), pluginId, work: body.work, subject: body.subject, responsibleUserId: member.userId, connectionId: active.plugin.connectionId, state: 'open', stopCode: null,
        seenVersion: null, attempt: 0, createdAt: at, createdBy: member.userId, updatedAt: at, eventId: null, closedBy: null, closedAt: null,
      }
      companyData.forCompany(member.companyId).outsideWorks.add(row)
      return ok(viewOf(row, labelOf(kind)))
    },

    /** The work as its responsible member (or an owner / admin) sees it. */
    async get(member: Member, workId: string): Promise<Outcome<OutsideWorkView>> {
      const found = await workFor(member, workId, true)
      if (!found.ok) return found.refusal
      return ok(viewOf(found.w, labelOf(found.kind)))
    },

    /** Read the work's own subject (the server fills `{id}`), and keep the version it returns for the next write. */
    /**
     * `POST /outside-work-claims`: the run core's claim, answered with the write's inputs the app builds the AI's tool
     * from. Left out when they cannot be read now: the app then starts nothing and gives the run back for later.
     */
    async claim(member: Member, body: unknown, appBuild: string | null): Promise<Outcome<{ run: AiRunView; created: boolean; write?: OutsideWorkWriteShape; procedureFile?: string; context?: OutsideWorkContextShape[] }>> {
      const claimed = await deps.claimRun(member, body, appBuild)
      if (!claimed.ok) return claimed
      const found = await workFor(member, (body as { workId: string }).workId)
      if (!found.ok) return ok(claimed.value)
      const shape = writeShapeOf(found.kind, found.plugin.manifest)
      // The procedure's file of the version the run is pinned to (the installed one: a pin of another is refused).
      const procedureFile = claimed.value.run.procedure?.pin ? found.kind.procedure : undefined
      // The reads around it, from the same version (left out when it cannot be read: the app then starts nothing).
      const context = claimed.value.run.procedure?.uses?.fingerprint === found.plugin.fingerprint ? contextShapeOf(found.kind, found.plugin.manifest) : null
      return ok({ ...claimed.value, ...(shape ? { write: shape } : {}), ...(procedureFile ? { procedureFile } : {}), ...(context ? { context } : {}) })
    },

    /**
     * The write's inputs as the work's AI may fill them (the claim's answer, outside-works.md "The responsible member's
     * PC"): from the business plugin installed now, without the subject and version inputs the server fills. A later
     * change of the declaration is the write's to refuse (it checks against the plugin installed then).
     */
    async writeShape(member: Member, workId: string): Promise<Outcome<OutsideWorkWriteShape>> {
      const found = await workFor(member, workId)
      if (!found.ok) return found.refusal
      const shape = writeShapeOf(found.kind, found.plugin.manifest)
      return shape ? ok(shape) : refuse('conflict', 'この仕事の書き込みは、いまの業務の版にありません', { code: 'WORK_KIND_GONE' })
    },

    /**
     * Read the work's own subject (the server fills `{id}`), keep the version it returns for the next write, and — for a
     * kind that declares them — whose work it is and the ids its later reads may take (outside-works.md "Reads around a
     * work"). From its run: fenced at the run's generation and pinned to the plugins it was claimed on, before every send
     * and after the answer (a lease lost meanwhile: no answer). A kind with reads around it counts this read too.
     */
    async read(member: Member, actor: CallActor, workId: string): Promise<Outcome<{ answer: PluginCallAnswer; work: OutsideWorkView }>> {
      const found = await workFor(member, workId)
      if (!found.ok) return found.refusal
      const { w, kind, plugin } = found
      const handed = handedRefusal(member, actor, w)
      if (handed) return handed
      if (w.state !== 'open') return refuse('conflict', statusOf(w), { code: 'WORK_NOT_OPEN', state: w.state })
      const store = companyData.forCompany(member.companyId).outsideWorks
      const run = ownRun(member, actor, w.id)
      const pinned = run && actor.runId ? pinnedUses(member.companyId, actor.runId) : null
      if (run && !runHeld(member, actor)) return notInStep()
      if (pinned !== null && pinned !== plugin.fingerprint) return PLUGIN_MOVED()
      // A kind with reads around it: one read at a time, counted against its limits (a kind without: as before).
      const tracked = kind.context !== undefined
      const busyKey = `${member.companyId}|${w.id}`
      if (tracked && reading.has(busyKey)) return CONTEXT_BUSY()
      if (tracked && !store.reserveRead(w.id, workContextLimits(kind))) return CONTEXT_LIMIT()
      if (tracked) reading.add(busyKey)
      try {
        // The read starts: ids an earlier read left are never taken again (a failed read leaves none either).
        const generation = kind.whose !== undefined || tracked ? store.nextContextGeneration(w.id) ?? 0 : (w.contextGeneration ?? 0)
        const at = { id: w.id, attempt: w.attempt, generation }
        const who = { call: own(plugin.manifest.calls, kind.read)?.who ?? [], asPerson: false }
        const permit: WorkReadPermit = {
          personLinked: false, dropSensitive: false, check: () => (run ? workMoved(member, actor, at, plugin, pinned, who) : null), sent: { value: false }, fingerprint: pinned,
        }
        const read = await calls.read(member, actor, w.pluginId, kind.read, { input: { id: w.subject } }, true, run, permit)
        if (tracked && !permit.sent.value) store.refundRead(w.id)
        if (!read.ok) return read
        if (tracked) store.addChars(w.id, answerChars(read.value))
        // Whose work it is is compared on every answer that came back — handed on or not, an object or not (none named:
        // no person): another one, or none, stops the reads around it for good (D5), also when the answer is refused below.
        const named = isObj(read.value.data) ? read.value.data : {}
        const stopIfAnother = () => { if (kind.whose !== undefined && read.value.outcome === 'ok') stopIfAnotherPerson(member.companyId, w.id, kind, named) }
        if (run) {
          // After the answer: the plugins first (an await), then one synchronous stretch to the end.
          const now = pinned !== null ? await plugins.active(member.companyId, w.pluginId) : null
          const moved = now && (!now.ok || now.plugin.fingerprint !== pinned) ? 'plugin-changed' : workMoved(member, actor, at, plugin, pinned, who)
          if (moved) {
            stopIfAnother()
            return moved === 'plugin-changed' ? PLUGIN_MOVED() : refuse('conflict', 'この仕事の実行が先に進んだため、読んだ答えは渡せません', { code: 'WORK_MOVED', reason: moved })
          }
        }
        const data = read.value.outcome === 'ok' && isObj(read.value.data) ? read.value.data : null
        const version = data ? data[kind.version] : undefined
        if (typeof version === 'string' && EXTERNAL_ID_RE.test(version)) store.setSeenVersion(w.id, w.attempt, version, clock.now())
        if (kind.whose !== undefined && read.value.outcome === 'ok') {
          // The stop first, whatever the generation; then the person and the ids, only at this read's generation.
          stopIfAnother()
          settleWhose(member.companyId, w, kind, generation, data ?? {})
        }
        return ok({ answer: read.value, work: viewOf(fresh(member.companyId, w.id), labelOf(kind)) })
      } finally {
        if (tracked) reading.delete(busyKey)
      }
    },

    /**
     * `POST /outside-works/:workId/context/:name`: one read around the work its kind declares (outside-works.md "Reads
     * around a work"; memo §5-2), only from the work's own live run. A person's read goes to the work's person — `{id}`
     * the person (`id: whose`) or an id an earlier answer of this generation showed in that read's declared sources
     * (`id_from`) — and its answer is handed on only when it is that person's (`owner`); a read about nobody takes its
     * declared inputs. Counted against the kind's limits; nothing sent when the work, its run or its plugins moved.
     */
    async context(member: Member, actor: CallActor, workId: string, name: string, body: unknown): Promise<Outcome<{ answer: PluginCallAnswer }>> {
      const found = await workFor(member, workId)
      if (!found.ok) return found.refusal
      const { w, kind, plugin } = found
      const handed = handedRefusal(member, actor, w)
      if (handed) return handed
      // Only the work's own live run, at the generation its token carries (D2: never a consultation's AI).
      if (!ownRun(member, actor, w.id) || !actor.runId || !runHeld(member, actor)) return notInStep()
      const pinned = pinnedUses(member.companyId, actor.runId)
      if (pinned === null || pinned !== plugin.fingerprint) return PLUGIN_MOVED()
      if (w.state !== 'open') return refuse('conflict', statusOf(w), { code: 'WORK_NOT_OPEN', state: w.state })
      if (draftWaitOver(w)) {
        await giveUp(member.companyId, w.id)
        return DRAFT_WAIT()
      }
      if (!w.seenVersion) return refuse('conflict', '先に問い合わせを読んでください', { code: 'WORK_READ_FIRST' })
      const use: WorkContextUse | undefined = typeof name === 'string' ? own(kind.context, name) : undefined
      if (!use) return refuse('not-found', 'この仕事で読めるものではありません', { code: 'CONTEXT_NOT_DECLARED' })
      const b = body === undefined || body === null ? {} : body
      if (!isObj(b) || Object.keys(b).some(k => !CONTEXT_BODY_KEYS.includes(k))) return refuse('bad-request', 'Body: { id? , input?, cursor? }', { code: 'CALL_INPUT_INVALID' })
      const store = companyData.forCompany(member.companyId).outsideWorks
      const busyKey = `${member.companyId}|${w.id}`
      if (reading.has(busyKey)) return CONTEXT_BUSY()
      reading.add(busyKey)
      try {
        // Read again after the awaits: from here to the call, one synchronous stretch.
        const now = store.work(w.id)
        if (!now || now.state !== 'open' || now.attempt !== w.attempt) return refuse('conflict', 'この仕事はもう進められません', { code: 'WORK_NOT_OPEN' })
        if (now.contextStop) return refuse('conflict', 'この仕事の本人が変わったため、周りは読めません。人に回してください', { code: 'CONTEXT_WHOSE_CHANGED' })
        const whose = now.whoseRef ?? null
        const generation = now.contextGeneration ?? 0
        let request: { input: Record<string, unknown>; part?: string; cursor?: unknown }
        if (use.kind === 'free') {
          if (b.id !== undefined) return refuse('bad-request', '番号は input に入れてください', { code: 'CALL_INPUT_INVALID' })
          request = { input: (b.input ?? {}) as Record<string, unknown>, ...(use.part ? { part: use.part } : {}), ...(b.cursor !== undefined ? { cursor: b.cursor } : {}) }
        } else {
          if (whose === null) return refuse('conflict', 'この仕事では、本人が確かめられていないため読めません', { code: 'CONTEXT_NO_SUBJECT' })
          if (b.input !== undefined || b.cursor !== undefined || (use.kind === 'whose' && b.id !== undefined)) {
            return refuse('bad-request', 'だれの情報を読むかはサーバーが入れます', { code: 'WORK_INPUT_PINNED' })
          }
          // `send_whose`: the person once more, for the outside's own owner check (it answers another's as not found).
          const person = use.sendWhose ? { [use.sendWhose]: whose } : {}
          if (use.kind === 'whose') request = { input: { id: whose, ...person } }
          else {
            if (typeof b.id !== 'string') return refuse('bad-request', 'id が要ります', { code: 'CALL_INPUT_INVALID' })
            // Only an id seen in this very read's declared sources, of this generation and person (which ids would do is never said).
            if (!contextIdSeen(kind, name, b.id, store.contextIds(w.id, generation))) return refuse('forbidden', 'この番号は、この仕事で読んだ答えに出てきていません', { code: 'CONTEXT_ID_NOT_SEEN' })
            request = { input: { id: b.id, ...person } }
          }
        }
        if (!store.reserveRead(w.id, workContextLimits(kind))) return CONTEXT_LIMIT()
        const at = { id: w.id, attempt: w.attempt, generation, whose }
        const callWho = own(plugin.manifest.calls, use.call)?.who ?? []
        // As the calls' gate decides it (D2): a person's read whose `who` lacks `ai` is the member's as a person.
        const who = { call: callWho, asPerson: use.kind !== 'free' && !callWho.includes('ai') }
        const permit: WorkReadPermit = {
          personLinked: use.kind !== 'free', dropSensitive: true, check: () => workMoved(member, actor, at, plugin, pinned, who), sent: { value: false }, fingerprint: pinned,
        }
        const read = await calls.read(member, actor, w.pluginId, use.call, request, false, true, permit)
        if (!permit.sent.value) store.refundRead(w.id)
        if (!read.ok) return read
        const chars = answerChars(read.value)
        store.addChars(w.id, chars)
        // After the answer: the plugins first (an await), then one synchronous stretch to the end.
        const active = await plugins.active(member.companyId, w.pluginId)
        if (!active.ok || active.plugin.fingerprint !== pinned) return PLUGIN_MOVED()
        const moved = workMoved(member, actor, at, plugin, pinned, who)
        if (moved === 'plugin-changed') return PLUGIN_MOVED()
        if (moved) return refuse('conflict', 'この仕事が先に進んだため、読んだ答えは渡せません', { code: 'CONTEXT_MOVED', reason: moved })
        if (read.value.outcome !== 'ok') return ok({ answer: read.value })
        if (chars > WORK_CONTEXT_ANSWER_MAX) return refuse('too-large', '読んだ答えが大きすぎるため渡せません', { code: 'CONTEXT_TOO_LARGE' })
        const data = isObj(read.value.data) ? read.value.data : null
        if (use.kind !== 'free' && !ownerMatches(use, data, whose)) {
          return refuse('conflict', '読んだ答えが、この仕事の本人のものではありません。人に回してください', { code: 'CONTEXT_OWNER_MISMATCH' })
        }
        if (use.kind === 'whose') store.addContextIds(w.id, generation, workContextIds(kind, name, data, whose), WORK_CONTEXT_IDS_MAX)
        return ok({ answer: read.value })
      } finally {
        reading.delete(busyKey)
      }
    },

    /**
     * Write the work's one draft: the server fills the subject and the version the last read saw; the caller gives the
     * other declared inputs only. Stored before it is sent; never sent twice with other inputs.
     */
    async write(member: Member, actor: CallActor, workId: string, body: unknown): Promise<Outcome<OutsideWriteAnswer>> {
      const found = await workFor(member, workId)
      if (!found.ok) return found.refusal
      const { w, kind } = found
      const handed = handedRefusal(member, actor, w)
      if (handed) return handed
      const store = companyData.forCompany(member.companyId).outsideWorks
      if (w.state !== 'open') return refuse('conflict', statusOf(w), { code: 'WORK_NOT_OPEN', state: w.state })
      if (!w.seenVersion) return refuse('conflict', '先に問い合わせを読んでください', { code: 'WORK_READ_FIRST' })
      const given = isObj(body) && isObj(body.input) ? body.input : isObj(body) && body.input === undefined ? {} : null
      if (!given) return refuse('bad-request', 'Body: { input }')
      if (own(given, kind.subject) !== undefined || own(given, kind.versionInput) !== undefined) {
        return refuse('bad-request', `「${kind.subject}」と「${kind.versionInput}」はサーバーが入れます`, { code: 'WORK_INPUT_PINNED' })
      }
      // An attempt that already has a write keeps that write's version (a later read does not move it).
      const existing = store.writeOf(w.id, w.attempt)
      // Past the draft's wait, a new draft is not sent (a person may be writing it now); a write already stored for this
      // attempt is settled as before (looked up, or the very same inputs after a 429), never left half-way.
      if (!existing && draftWaitOver(w)) {
        await giveUp(member.companyId, w.id)
        return DRAFT_WAIT()
      }
      const version = existing?.version ?? w.seenVersion
      const input = { ...given, [kind.subject]: w.subject, [kind.versionInput]: version }
      const key = keyOf(w.id, version, w.attempt)
      const bodyHash = sha256(canonicalJson(input))
      const at = clock.now()

      // One write per attempt, stored before it is sent. The same attempt again: only the very same inputs, and only
      // when nothing could have been applied (a 429); a pending write no request of this process is sending (the
      // server stopped half-way) is looked up, never re-sent; everything else answers what is known.
      if (existing) {
        if (existing.id !== key) return refuse('conflict', 'この回の下書きは、もう送っています', { code: 'WORK_WRITE_EXISTS' })
        // The key stands for the inputs it was first sent with: after a 429, only the very same inputs go again.
        if (existing.bodyHash !== bodyHash) return refuse('conflict', '回数の上限で止まった下書きは、同じ中身でもう一度送ってください', { code: 'WORK_RETRY_SAME_INPUT', state: existing.state })
        if (existing.state === 'pending' && !inFlight.has(existing.id)) {
          const settled = await settleUnknown(member.companyId, w, existing.id)
          const view = viewOf(fresh(member.companyId, w.id), labelOf(kind))
          return ok(settled === 'applied' ? { outcome: 'drafted', work: view } : { outcome: 'unknown', work: view })
        }
        if (existing.state !== 'rate_limited') return refuse('conflict', '下書きは送ったところです。結果を待ってください', { code: 'WORK_WRITE_IN_FLIGHT', state: existing.state })
        store.settleWrite(key, 'pending', null, at)
      } else if (!store.addWrite({ id: key, workId: w.id, attempt: w.attempt, version, bodyHash, state: 'pending', code: null, createdAt: at, settledAt: null })) {
        return refuse('conflict', 'この回の下書きは、もう送っています', { code: 'WORK_WRITE_EXISTS' })
      }

      inFlight.add(key)
      try {
        const sent = await calls.act(member, actor, w.pluginId, kind.write, input, key, ownRun(member, actor, w.id))
        if (!sent.ok) {
          // Refused before anything left ACB (the gate, a stop, the pace): the stored write goes, the work stays open.
          store.dropUnsent(key)
          return sent
        }
        return ok(await settle(member, w, kind, key, sent.value))
      } finally {
        inFlight.delete(key)
      }
    },

    /**
     * 「片付け」: the responsible member or an owner / admin closes a work that stopped or waits for a person, after looking
     * at it (the outside side as it is). Never a work still open or one whose write is being sent.
     */
    async close(member: Member, workId: string): Promise<Outcome<OutsideWorkView>> {
      const store = companyData.forCompany(member.companyId).outsideWorks
      const w = typeof workId === 'string' && ID_RE.test(workId) ? store.work(workId) : null
      if (!w || !(w.responsibleUserId === member.userId || hasFullAccess(member.role))) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      // An open work too, by an owner / admin only: one its member can no longer work (left, another account) must not stay forever.
      const closable = w.state === 'needs_person' || w.state === 'stopped' || (w.state === 'open' && hasFullAccess(member.role))
      if (!closable) return refuse('conflict', '止まっている仕事だけ片付けられます', { code: 'WORK_NOT_STOPPED', state: w.state })
      const last = store.latestWrite(w.id)
      if (last?.state === 'pending' && inFlight.has(last.id)) return refuse('conflict', '下書きを送っているところです', { code: 'WORK_WRITE_IN_FLIGHT' })
      if (!store.close(w.id, { state: w.state, attempt: w.attempt }, member.userId, clock.now())) return refuse('conflict', 'ほかの人が先に変えました。読み直してください', { code: 'WORK_CHANGED' })
      return ok(viewOf(fresh(member.companyId, w.id), w.work))
    },

    /**
     * The works: `mine` (the member's own, as responsible) or `all` (owners / admins). Operational facts only, never a
     * body. `pluginId` (one business plugin's, e.g. its admin page) and `before` (the next page, from `nextBefore`)
     * only narrow what the scope already shows, before the page is cut. The order is the last change (`updated_at`), so a
     * work that changes while someone pages moves to the top: it shows again on a fresh read, never twice on one.
     */
    list(member: Member, scope: unknown, query: { pluginId?: unknown; before?: unknown } = {}): Outcome<{ works: OutsideWorkView[]; nextBefore: string | null }> {
      if (scope !== 'mine' && scope !== 'all') return refuse('bad-request', 'scope は mine か all です')
      if (scope === 'all' && !hasFullAccess(member.role)) return refuse('forbidden', 'すべての仕事を見るのは、持ち主と管理者だけです')
      const { pluginId, before } = query
      if (pluginId !== undefined && (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId) || pluginId.length > 40)) return refuse('bad-request', 'pluginId: a business plugin id')
      const from = before === undefined ? null : typeof before === 'string' ? WORKS_BEFORE_RE.exec(before) : null
      if (before !== undefined && !from) return refuse('bad-request', 'before: <updatedAt>~<id>')
      const rows = companyData.forCompany(member.companyId).outsideWorks.works({
        ...(scope === 'mine' ? { responsibleUserId: member.userId } : {}),
        ...(pluginId !== undefined ? { pluginId } : {}),
        ...(from ? { before: { updatedAt: from[1], id: from[2] } } : {}),
      }, LIST_LIMIT)
      const tail = rows.at(-1)
      return ok({ works: rows.map(w => viewOf(w, w.work)), nextBefore: rows.length === LIST_LIMIT && tail ? `${tail.updatedAt}~${tail.id}` : null })
    },

    /** Owners / admins: who the works of each kind (with `start_on`) of the company's business plugins go to. */
    async routes(member: Member): Promise<Outcome<{ routes: OutsideWorkRouteView[] }>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', '仕事の行き先を見るのは、持ち主と管理者だけです')
      const store = companyData.forCompany(member.companyId).outsideWorks
      const stored = store.routes()
      const out: OutsideWorkRouteView[] = []
      for (const install of companyData.forCompany(member.companyId).plugins.installs()) {
        const active = await plugins.active(member.companyId, install.pluginId)
        if (!active.ok) {
          // Its routes stay listed, with why nothing comes.
          for (const route of stored.filter(r => r.pluginId === install.pluginId)) {
            out.push({
              pluginId: route.pluginId, work: route.work, label: route.work, startOn: [], responsibleUserId: route.responsibleUserId,
              enabled: route.enabled, enabledAt: route.enabled ? route.enabledAt : null, dailyCap: route.dailyCap,
              madeToday: madeToday(member.companyId, route.pluginId, route.work), waiting: 0, problem: route.enabled ? 'plugin-not-running' : 'off',
              backupUserIds: [...route.backupUserIds], handoverMinutes: route.handoverMinutes,
            })
          }
          continue
        }
        for (const [name, kind] of Object.entries(active.plugin.manifest.works ?? {})) {
          if (kind.startOn.length === 0) continue
          const route = store.route(install.pluginId, name)
          out.push({
            pluginId: install.pluginId, work: name, label: kind.label, startOn: [...kind.startOn],
            responsibleUserId: route?.responsibleUserId ?? null, enabled: route?.enabled ?? false, enabledAt: route?.enabled ? route.enabledAt : null,
            dailyCap: route?.dailyCap ?? OUTSIDE_WORK_DAILY_CAP_DEFAULT, madeToday: madeToday(member.companyId, install.pluginId, name),
            waiting: route?.enabled ? store.waitingEvents(active.plugin.connectorId, active.plugin.connectionId, kind.startOn, route.enabledAt) : 0,
            problem: await routeProblem(member.companyId, install.pluginId, name, route),
            backupUserIds: [...(route?.backupUserIds ?? [])], handoverMinutes: route?.handoverMinutes ?? OUTSIDE_WORK_HANDOVER_DEFAULT_MINUTES,
          })
        }
      }
      return ok({ routes: out })
    },

    /**
     * Owners / admins: the member responsible for the works a kind's events start, on or off. The member must be allowed
     * the kind's read (its `who`); turning on counts only events received from now on (no backlog floods anyone).
     */
    async setRoute(member: Member, pluginId: string, work: string, body: unknown): Promise<Outcome<{ routes: OutsideWorkRouteView[] }>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', '仕事の行き先を決めるのは、持ち主と管理者だけです')
      if (!isObj(body) || typeof body.responsibleUserId !== 'string' || typeof body.enabled !== 'boolean') return refuse('bad-request', 'Body: { responsibleUserId, enabled, dailyCap? }')
      if (body.dailyCap !== undefined && !(Number.isInteger(body.dailyCap) && (body.dailyCap as number) >= 1 && (body.dailyCap as number) <= OUTSIDE_WORK_DAILY_CAP_MAX)) {
        return refuse('bad-request', `1日の上限は 1〜${OUTSIDE_WORK_DAILY_CAP_MAX} の整数です`, { code: 'DAILY_CAP_INVALID' })
      }
      const store = companyData.forCompany(member.companyId).outsideWorks
      const before = typeof pluginId === 'string' && typeof work === 'string' ? store.route(pluginId, work) : null
      // The handover's list and wait: left out → kept as they are (an older admin page), the defaults for a new route.
      // A list that names the responsible member again is refused, never trimmed without a word.
      const backups = body.backupUserIds === undefined ? before?.backupUserIds ?? [] : readBackups(body.backupUserIds, body.responsibleUserId)
      if (!backups || backups.includes(body.responsibleUserId)) {
        return refuse('bad-request', `予備の担当者は、担当者と違う人を ${OUTSIDE_WORK_CANDIDATES_MAX - 1} 人まで（重ねずに）`, { code: 'BACKUPS_INVALID' })
      }
      const handoverMinutes = body.handoverMinutes === undefined ? before?.handoverMinutes ?? OUTSIDE_WORK_HANDOVER_DEFAULT_MINUTES : body.handoverMinutes
      if (!Number.isInteger(handoverMinutes) || (handoverMinutes as number) < OUTSIDE_WORK_HANDOVER_MIN_MINUTES || (handoverMinutes as number) > OUTSIDE_WORK_HANDOVER_MAX_MINUTES) {
        return refuse('bad-request', `次の人に回すまでの待ち時間は ${OUTSIDE_WORK_HANDOVER_MIN_MINUTES}〜${OUTSIDE_WORK_HANDOVER_MAX_MINUTES} 分の整数です`, { code: 'HANDOVER_MINUTES_INVALID' })
      }
      const handover = { backupUserIds: backups, handoverMinutes: handoverMinutes as number }
      // Turning a stored route off always works (its member left, the plugin stopped): nothing to check.
      if (!body.enabled && before) {
        const at = clock.now()
        // A member named while it is off must be one now (the read is checked again when it is turned on and every tick).
        for (const named of [body.responsibleUserId, ...backups]) {
          if (named !== before.responsibleUserId && !before.backupUserIds.includes(named) && roleOf(member.companyId, named) === null) {
            return refuse('bad-request', 'この人はこの会社のメンバーではありません', { code: 'RESPONSIBLE_NOT_MEMBER' })
          }
        }
        // No await since `before` was read: nothing can have changed it in between.
        transactions.run(() => {
          store.setRoute({
            ...before, responsibleUserId: body.responsibleUserId as string, enabled: false, ...handover,
            dailyCap: (body.dailyCap as number | undefined) ?? before.dailyCap, updatedAt: at, updatedBy: member.userId,
          })
          companyData.forCompany(member.companyId).plugins.addHistory({
            id: ids.newId(), pluginId, action: 'work-route', at, by: member.userId,
            change: JSON.stringify({ work, responsibleUserId: body.responsibleUserId, enabled: false, ...handover, before: { responsibleUserId: before.responsibleUserId, enabled: before.enabled } }),
          })
        })
        return this.routes(member)
      }
      const active = await plugins.active(member.companyId, pluginId)
      if (!active.ok) return notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId))
      const kind = typeof work === 'string' ? own(active.plugin.manifest.works, work) : undefined
      if (!kind || kind.startOn.length === 0) return refuse('not-found', '出来事から始まる仕事の種類ではありません', { code: 'WORK_KIND_NOT_FOUND' })
      if (!responsibleAllowed(member.companyId, pluginId, active.plugin.manifest, kind, body.responsibleUserId)) {
        return refuse('bad-request', 'この人は、この仕事の問い合わせを読めません（役割を割り当ててください）', { code: 'RESPONSIBLE_NOT_ALLOWED' })
      }
      // Every backup too: each may take the works, so each must be allowed the read as a person and as their AI.
      const notAllowed = backups.find(b => !responsibleAllowed(member.companyId, pluginId, active.plugin.manifest, kind, b))
      if (notAllowed) {
        return refuse('bad-request', '予備の担当者に、この仕事の問い合わせを読めない人がいます（役割を割り当ててください）', { code: 'BACKUP_NOT_ALLOWED', userId: notAllowed })
      }
      // An event starts one work: another kind already on for one of these events of the same connector is refused.
      if (body.enabled) {
        for (const other of store.routes()) {
          if (!other.enabled || (other.pluginId === pluginId && other.work === work)) continue
          const o = await plugins.active(member.companyId, other.pluginId)
          const otherKind = o.ok && o.plugin.connectorId === active.plugin.connectorId ? own(o.plugin.manifest.works, other.work) : undefined
          const shared = otherKind?.startOn.filter(t => kind.startOn.includes(t)) ?? []
          if (shared.length > 0) return refuse('conflict', `同じ知らせ（${shared.join(', ')}）から始まる仕事が、ほかにもう動いています`, { code: 'START_ON_TAKEN', pluginId: other.pluginId, work: other.work })
        }
      }
      const at = clock.now()
      const enabledAt = body.enabled && before?.enabled ? before.enabledAt : at
      const changed = transactions.run(() => {
        // Read again after the awaits: another owner / admin's change in between is never overwritten without a word.
        if ((store.route(pluginId, work)?.updatedAt ?? null) !== (before?.updatedAt ?? null)) return true
        const dailyCap = (body.dailyCap as number | undefined) ?? before?.dailyCap ?? OUTSIDE_WORK_DAILY_CAP_DEFAULT
        store.setRoute({
          pluginId, work, responsibleUserId: body.responsibleUserId as string, enabled: body.enabled as boolean, enabledAt, dailyCap,
          startOn: [...kind.startOn], connectorId: active.plugin.connectorId, updatedAt: at, updatedBy: member.userId, ...handover,
        })
        companyData.forCompany(member.companyId).plugins.addHistory({
          id: ids.newId(), pluginId, action: 'work-route', at, by: member.userId,
          change: JSON.stringify({
            work, responsibleUserId: body.responsibleUserId, enabled: body.enabled, dailyCap, ...handover,
            before: before ? { responsibleUserId: before.responsibleUserId, enabled: before.enabled, dailyCap: before.dailyCap, backupUserIds: before.backupUserIds, handoverMinutes: before.handoverMinutes } : null,
          }),
        })
        return false
      })
      if (changed) return refuse('conflict', 'ほかの人が先に変えました。読み直してください', { code: 'ROUTE_CHANGED' })
      return this.routes(member)
    },

    /**
     * The server clock (no AI): each enabled route's events of its `start_on` types, received after it was turned on and
     * not routed yet, oldest first, `ROUTE_EVENTS_PER_TICK` a tick. Each becomes a work for the route's responsible member
     * — or goes to the open work already about that subject — **in one transaction with its routed mark** (the event is
     * routed once: a compare-and-set on its state, and an event starts a kind of work once: a unique index). An event
     * without a usable subject is marked and never looked at again. Nothing while the plugin does not run or the
     * responsible member may not read (the events wait, the route shows why).
     */
    async routeEvents(companyId: string): Promise<number> {
      const handle = companyData.forCompany(companyId)
      const store = handle.outsideWorks
      // An event's state is the webhooks area's: marked through its port.
      const events = handle.webhooks
      // A run past its time limit that nobody ended (its app gone): its work waits for a person.
      // Asked of the runs themselves (never the oldest open works first: unclaimed ones would hide a later overdue run).
      for (const w of store.overdueRunWorks(new Date(clock.nowMs() - OUTSIDE_WORK_RUN_LIMIT_MS).toISOString(), LIST_LIMIT)) endForTime(companyId, w.id)
      // A work whose draft's wait is over goes to a person (owner decision 2026-12-03: 30 minutes, the safe side).
      const waitedSince = new Date(clock.nowMs() - OUTSIDE_WORK_DRAFT_WAIT_MS).toISOString()
      for (const w of store.lateEventWorks(waitedSince, false, LIST_LIMIT)) await giveUp(companyId, w.id)
      // One whose draft was being sent when a server stopped (no request of this process sends it): looked up by its
      // key, never sent again — applied → drafted, anything else → a person (`unknown-result`).
      for (const w of store.lateEventWorks(waitedSince, true, LIST_LIMIT)) {
        const last = store.latestWrite(w.id)
        if (!last || last.state !== 'pending' || inFlight.has(last.id)) continue
        // Only on the account it was sent to (the same rule as a person's reconcile): the plugin not running now →
        // next tick; another connection → never asked there (the same ids may name something else), a person looks.
        const active = await plugins.active(companyId, w.pluginId)
        if (!active.ok) continue
        if (active.plugin.connectionId !== w.connectionId) { settleAsUnknown(companyId, w, last.id, 'connection-changed'); continue }
        try { await settleUnknown(companyId, w, last.id) } catch (err) { log?.('Outside work: a late pending write could not be looked up', err, { company: logId(companyId), work: logId(w.id) }) }
      }
      // Ids remembered for works no longer open or of an older generation (a second layer: the triggers remove them).
      store.pruneContextIds()
      let made = 0
      for (const listed of store.routes()) {
        if (!listed.enabled) continue
        const active = await plugins.active(companyId, listed.pluginId)
        if (!active.ok) continue
        // Read again after the await (a person may have turned it off and on meanwhile): from here to the last event
        // it is one synchronous stretch. Events that happened outside before it was turned on never start a work,
        // however many pages of them a poll brings in later (owner decision 2026-12-03: 途中から).
        const route = store.route(listed.pluginId, listed.work)
        if (!route?.enabled) continue
        events.markBeforeStart(route.connectorId, route.startOn, route.enabledAt)
        const kind = own(active.plugin.manifest.works, route.work)
        if (!kind || kind.startOn.length === 0 || !responsibleAllowed(companyId, route.pluginId, active.plugin.manifest, kind, route.responsibleUserId)) continue
        const plugin = active.plugin
        for (const e of store.unroutedEvents(plugin.connectorId, plugin.connectionId, kind.startOn, route.enabledAt, ROUTE_EVENTS_PER_TICK)) {
          let fields: unknown
          try { fields = JSON.parse(e.fields) } catch { fields = null }
          const subject = isObj(fields) ? fields[kind.subject] : undefined
          if (typeof subject !== 'string' || !EXTERNAL_ID_RE.test(subject)) { events.markUnroutable(e.id); continue }
          const at = clock.now()
          try {
            transactions.run(() => {
              // Only a work on the same connection (another outside account's same id names something else) and of the
              // route's responsible member now (a work left with someone else is never fed more) — or, for a work with
              // candidates (the handover), whoever of them took it: it is still this kind's one work about the subject.
              const handed = store.openEventWorkAbout(route.pluginId, route.work, subject, plugin.connectionId)
              const open = store.openWorkAbout(route.pluginId, route.work, subject, plugin.connectionId, route.responsibleUserId)
                ?? (handed?.candidates ? handed : null)
              // The day's cap (counted in the write's transaction): over it this event and the ones after it wait, in order.
              if (!open && store.eventWorksSince(route.pluginId, route.work, dayStart()) >= route.dailyCap) throw new CapReached()
              const workId = open?.id ?? ids.newId()
              if (!open) {
                // With backups, the list and the wait are copied onto the work: a later change of the route never moves
                // who may take a work already made (outside-works.md "The handover").
                const candidates = route.backupUserIds.length > 0 ? [route.responsibleUserId, ...route.backupUserIds] : null
                store.add({
                  id: workId, pluginId: route.pluginId, work: route.work, subject, responsibleUserId: route.responsibleUserId, connectionId: plugin.connectionId,
                  state: 'open', stopCode: null, seenVersion: null, attempt: 0, createdAt: at, createdBy: 'event', updatedAt: at, eventId: e.id, closedBy: null, closedAt: null,
                  candidates, handoverMinutes: candidates ? route.handoverMinutes : null,
                })
              }
              // Another tick took it first: roll the work back with it.
              if (!events.markRouted(e.id, workId)) throw new RouteRaced()
              if (!open) made++
            })
          } catch (err) {
            if (err instanceof CapReached) break
            if (err instanceof RouteRaced) continue
            // One event that cannot be taken never holds up the rest of the company's clock: set aside, never retried.
            log?.('Outside work routing: an event could not be taken', err, { company: logId(companyId), event: logId(e.id) })
            events.markUnroutable(e.id)
          }
        }
      }
      return made
    },

    /** The business plugins with a kind of work turned on: whose connectors' events lists the clock reads. */
    pluginsListening(companyId: string): string[] {
      return companyData.forCompany(companyId).outsideWorks.routes().filter(r => r.enabled).map(r => r.pluginId)
    },

    /** The runs of works on their responsible member's PC (ai-runs.ts's subject kind `outside-work`). */
    runSubjects,

    /**
     * `GET /me/outside-work-turns`: the member's works their PC may run now (started by an event, open, theirs; no live or
     * waiting run). Operational facts only, never a body.
     */
    async turns(member: Member): Promise<Outcome<{ turns: OutsideWorkView[] }>> {
      const store = companyData.forCompany(member.companyId).outsideWorks
      const mine = store.works({ responsibleUserId: member.userId, states: ['open'], startedByEvent: true }, LIST_LIMIT)
      // The handover: untaken works naming the member among their candidates, listed once they may take them.
      const rows = [...mine, ...store.untakenFor(member.userId, LIST_LIMIT).filter(w => !mine.some(o => o.id === w.id))]
      const out: OutsideWorkView[] = []
      for (const w of rows) {
        if (w.eventId === null || !claimableNow(member.companyId, w.id)) continue
        const found = await takeable(member, w.id)
        // The member is the one who would run it: never another candidate's id (an untaken work still names its first).
        if (found.ok) out.push({ ...viewOf(found.w, labelOf(found.kind)), responsibleUserId: member.userId })
      }
      return ok({ turns: out })
    },

    /** A person (the responsible member or an owner / admin) asks again whether a lost write was applied. */
    async reconcile(member: Member, workId: string): Promise<Outcome<OutsideWorkView>> {
      const found = await workFor(member, workId, true)
      if (!found.ok) return found.refusal
      const { w, kind } = found
      const last = companyData.forCompany(member.companyId).outsideWorks.latestWrite(w.id)
      // A lost answer, or a write left pending by a stopped server (no request of this process is sending it).
      const abandoned = last?.state === 'pending' && !inFlight.has(last.id) && w.state === 'open'
      if (!last || !(abandoned || (last.state === 'unknown' && w.state === 'needs_person'))) return refuse('conflict', '確かめる書き込みはありません', { code: 'WORK_NOTHING_TO_RECONCILE' })
      await settleUnknown(member.companyId, w, last.id)
      return ok(viewOf(fresh(member.companyId, w.id), labelOf(kind)))
    },
  }

  async function settle(member: Member, w: OutsideWorkRow, kind: PluginWork, key: string, a: CallActAnswer): Promise<OutsideWriteAnswer> {
    const store = companyData.forCompany(member.companyId).outsideWorks
    const at = clock.now()
    const view = () => viewOf(fresh(member.companyId, w.id), labelOf(kind))
    const done = (state: OutsideWriteState, code: string | null, to: Parameters<typeof move>[2] | null) =>
      transactions.run(() => {
        store.settleWrite(key, state, code, at)
        if (to) move(member.companyId, w, to)
      })
    if (a.outcome === 'applied') {
      done('applied', null, { state: 'drafted', stopCode: null })
      return { outcome: 'drafted', work: view() }
    }
    if (a.outcome === 'unknown') {
      const settled = await settleUnknown(member.companyId, w, key)
      return settled === 'applied' ? { outcome: 'drafted', work: view() } : { outcome: 'unknown', work: view() }
    }
    if (a.outcome === 'not-sent') {
      // Nothing left ACB after the gate (a precheck stopped it): the write goes, the work stays as it was.
      store.dropUnsent(key)
      return { outcome: 'refused', code: null, work: view() }
    }
    if (a.rateLimited) {
      done('rate_limited', a.code ?? null, null)
      return { outcome: 'rate-limited', work: view() }
    }
    const code = a.code ?? null
    if (code !== null && kind.stale.regenerate.includes(code)) {
      if (w.attempt === 0) {
        // Once: the subject moved; read the newest version and write again (a new version and attempt: a new key).
        done('stale', code, { state: 'open', attempt: 1, seenVersion: null, stopCode: null })
        return { outcome: 'read-again', work: view() }
      }
      done('stale', code, { state: 'stopped', stopCode: 'moved-again' })
      return { outcome: 'stopped', work: view() }
    }
    if (code !== null && kind.stale.stop.includes(code)) {
      done('stale', code, { state: 'stopped', stopCode: code })
      return { outcome: 'stopped', work: view() }
    }
    done('refused', code, { state: 'needs_person', stopCode: code ?? `status-${a.status ?? 'unknown'}` })
    return { outcome: 'refused', code, work: view() }
  }
}

class CapReached extends Error {
  constructor() { super('daily cap reached'); this.name = 'CapReached' }
}

class RouteRaced extends Error {
  constructor() { super('routed meanwhile'); this.name = 'RouteRaced' }
}

export type OutsideWorks = ReturnType<typeof createOutsideWorks>
