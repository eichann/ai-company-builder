/**
 * The checks of a typed operation (plugins.md "Typed operations", steps 1–3
 * and 8): the record (or the folder a created record goes to) is readable,
 * the plugin runs, the AI is not stopped, the operation exists and the record
 * is linked through the current connection, `who`; the policy gates; and the
 * precheck repeated right before every send. Nothing is sent or written here.
 */
import { claimedAt } from '../../shared/core/ai-run-machine'
import { FULL_ACCESS_ROLES } from '../../shared/core/permissions'
import { isSameOrAncestorPath } from '../../shared/core/paths'
import {
  PLUGIN_ID_RE, asksFirst, effectiveOperationPolicy, notAuto, writeViews,
  type AcbValue, type FieldPolicy, type WriteValues, type WriteWhen, type PluginManifest, type PluginOperation, type PluginStep,
} from '../../shared/core/plugins'
import type { LedgerValue } from '../../shared/core/record-ledger'
import { ONTOLOGY_NAME_RE, callOf, reaches } from '../../shared/core/record-types'
import { RECORD_ID_RE } from '../../shared/core/records'
import { PLUGIN_RUN_STEP_SEPARATOR } from '../../shared/core/plugin-run-step-name'
import { stepAllowsCall, stepAllowsOperation } from '../../shared/core/plugin-step-connector'
import { AI_STOPPED_WORDS, aiStopCovers } from '../../shared/core/agent-stop'
import type { AiRunRow } from '../ports/ai-runs'
import type { CompanyData } from '../ports/company-data'
import type { RecordRow } from '../ports/records'
import { memberNow, type Member } from './access'
import { refuse, type Refusal } from './outcome'
import { conflict, engineWho, notActive, notFound, type OperationActor, type PluginOperationDeps } from './plugins/plugin-operation-common'
import { installsAsPrepared, withNow } from './plugins/plugin-connector'
import { pluginAudience } from './plugins/plugin-audience'
import type { ActivePlugin } from './plugins/plugins'
import { recordReader } from './record-access'
import { actorGone, mayAct, NOT_VIA } from './record-engine'
import { CREATE_NOT_ALLOWED } from '../../shared/core/type-create'
import { notInStep } from './not-in-step'
import { RECORDS_DISABLED } from './records'

/** An operation's write as its type's rules are asked about it: the values asked, and the raw ones the outside would hold. */
export interface OperationWrite {
  object: string
  recordId: string | null
  asked: Record<string, AcbValue>
  written: Record<string, string>
  by: { kind: string }
  /** Whether the same call may carry this field too; absent: what it writes is fixed (an approved request, an undo). */
  gives?: (field: string) => boolean
  /**
   * A person's own write, as the engine's (record-engine/type-rules.ts `writerOk`): one `ok_by` names gives their OK by
   * writing it themselves. Absent: no write here is anyone's OK.
   */
  author?: { member: Member; actor: Pick<OperationActor, 'kind' | 'via'>; place: string; askedBy: readonly (string | null)[] }
  /**
   * A request that goes to an approval: an `ok_by` rule is the approver's to give by approving (owner decision
   * 2026-12-22), asked when it is approved (`author`: the approver) — not refused when the request is made.
   */
  okAtApproval?: true
}

/**
 * A create's policy now. A create of a record is never `auto` whatever the
 * declaration or mapping say (checked here too, not only by the parser).
 */
export function createPolicy(plugin: ActivePlugin, operation: string, op: PluginOperation, when: WriteWhen = {}): FieldPolicy {
  const p = effectiveOperationPolicy(plugin.manifest, operation, plugin.mapping, when)
  return op.createsRecord && p === 'auto' ? 'prior' : p
}


/** Every field still `auto` under the plugin's mapping now (the precheck before a send); `values()` read at that moment. */
export const fieldsAuto = (operation: string, fields: string[], values?: () => WriteValues, when: () => WriteWhen = () => ({})) => (p: ActivePlugin) => {
  // Who writes is judged here, right before the write (a run may have started or ended since the request came in).
  const n = notAuto(p, operation, fields, values?.(), when())
  return n.prior.length + n.off.length === 0
}

/**
 * The business × operation gate (plan C4, plugins.md "The gate of a step's
 * run"): an execution run of a business plugin's step is named
 * `<pluginId>__<step>` (a plugin id has no `_`, so the first `__` splits it;
 * C5 claims runs under this name). null = not a plugin step (a core step such
 * as minutes reading keeps what it had).
 */
export function parsePluginRunStep(runStep: string): { pluginId: string; step: string } | null {
  const at = runStep.indexOf(PLUGIN_RUN_STEP_SEPARATOR)
  if (at < 0) return null
  const pluginId = runStep.slice(0, at)
  const step = runStep.slice(at + PLUGIN_RUN_STEP_SEPARATOR.length)
  return PLUGIN_ID_RE.test(pluginId) && ONTOLOGY_NAME_RE.test(step) ? { pluginId, step } : null
}

/** An operation called from where its `via` does not list (a plugin's screen, a run, the core's screens). */
const notVia = () => refuse('forbidden', NOT_VIA.error, { code: NOT_VIA.code })

/** The step's declaration (own property only), or null. */
export const stepOf = (manifest: Pick<PluginManifest, 'steps'>, name: string): PluginStep | null =>
  Object.prototype.hasOwnProperty.call(manifest.steps, name) ? manifest.steps[name] : null

/**
 * An operation that never runs without a person's approval (`asksFirst`,
 * shared/core): it reaches people outside the company, moves money
 * (`moves_money`) or creates a record (統合版: never `ok_from`, never direct).
 * In a step's run it can only become an approval request, so the step must
 * declare the `approvals` tool.
 */
export { asksFirst }

/**
 * The run claimed now in this conversation (`ai_runs.conversation_id`), or null: a token issued for it without `run` is
 * still that run's turn, with no person there. A run waiting for a person is not: the person talking in it is there.
 * The one judgement of "nobody there" from a conversation — the calls' gate and tool list, the field policies
 * (`writeWhen`) and the records' write gate (`runWriteRefusal`) all ask this.
 */
export function runClaimedIn(handle: Pick<CompanyData, 'aiRuns'>, userId: string, conversationId: string | null | undefined, nowMs: number): string | null {
  if (!conversationId) return null
  return handle.aiRuns.openOf(userId).find(r => r.conversationId === conversationId && claimedAt(r, nowMs))?.id ?? null
}

/** Where the record (or the created record's folder) sits, for `who`'s department managers. */
export const placeOf = (row: RecordRow) => row.path ?? row.folder ?? ''

/**
 * Through whom does `userId` hold the business role `role` of `pluginId` for this record
 * (its まとまり; a create's record not made yet: the company's assignment): themselves, else an
 * absent holder they stand in for; null: they do not. A delegate's own OK (`ok_by`) is never the holder's.
 * Bound once by the plugins lane (plan C3, `composition/plugins.ts`); until
 * then a `role:` entry in an operation's `who` matches no one.
 */
export type OperationRoleHolds = (companyId: string, pluginId: string, recordId: string | null, role: string, userId: string) => string | null

/**
 * The step a run may use (plan C5, services/plugins/plugin-steps.ts `stepOfRun`): the
 * installed step narrowed by the work's pinned version; false when the pinned
 * version may not run now (the operator stopped it, it is gone). Bound once by
 * the plugins lane; until then the installed step decides alone.
 */
export type RunStepOf = (companyId: string, run: { step: string; procedure: string | null; subject?: AiRunRow['subject'] }) => Promise<PluginStep | null | false>

/**
 * The step an AI's call is bound to (plan C4 / C5): its execution run's, or — for a consultation
 * started from a `start: person` step (plugin-steps.md) — that step, as a run would name it, with
 * the work's pin. null: not bound (a member's ordinary consultation, a core step's run is its own
 * run); 'missing': a run that cannot be read (nothing passes).
 */
export function boundStepOf(
  handle: Pick<CompanyData, 'aiRuns' | 'pluginSteps'>, userId: string, actor: { runId?: string | null; conversationId?: string | null },
): { step: string; procedure: string | null; subject?: AiRunRow['subject'] } | null | 'missing' {
  if (actor.runId) return handle.aiRuns.byId(actor.runId) ?? 'missing'
  if (!actor.conversationId) return null
  const bound = handle.pluginSteps.consultationStep(userId, actor.conversationId)
  if (!bound) return null
  const step = `${bound.pluginId}${PLUGIN_RUN_STEP_SEPARATOR}${bound.step}`
  const pin = handle.pluginSteps.pin(bound.recordId, bound.pluginId, bound.step)?.pin
  return { step, procedure: pin ? JSON.stringify({ step, app: null, plugins: [], pin }) : null }
}

export function createOperationChecks(deps: Pick<PluginOperationDeps, 'companyData' | 'plugins' | 'roleOf' | 'managedFolders' | 'aiStops' | 'writer' | 'clock'>) {
  const { companyData, plugins } = deps
  const inRun = (member: Member, conversationId: string | null | undefined) => runClaimedIn(companyData.forCompany(member.companyId), member.userId, conversationId, deps.clock.nowMs()) !== null
  let roleHolds: OperationRoleHolds | null = null
  const useRoles = (r: OperationRoleHolds) => { roleHolds = r }
  let runStepOf: RunStepOf | null = null
  const usePinnedSteps = (f: RunStepOf) => { runStepOf = f }

  function readable(member: Member, recordId: string | null): RecordRow | null {
    if (recordId === null) return null
    const handle = companyData.forCompany(member.companyId)
    const row = RECORD_ID_RE.test(recordId) ? handle.records.byIds([recordId])[0] : undefined
    if (!row || row.removedAt !== null || !recordReader(member, handle.scopes.listWithRules()).record(row)) return null
    return row
  }

  /**
   * The meeting a change rests on (「元の会議」, `basis.meetingId` as an approval request names it), with the member as
   * their membership says now (removed or demoted while the write was awaited: by what they hold now); null: no longer
   * a member. Whether they may name it is the writer's (record-engine/evidence.ts `meetingMaterial`), right before it writes.
   */
  function basisOf(member: Member, meetingId: string): { actor: Member; meetingId: string } | null {
    const actor = memberNow(deps.roleOf, member.companyId, member.userId)
    return actor === null ? null : { actor, meetingId }
  }

  /** Would the member see a record the plugin made in `folder` now? Its folder **and** the plugin's audience. */
  function newRecordReadable(member: Member, pluginId: string, folder: string): boolean {
    const handle = companyData.forCompany(member.companyId)
    return recordReader(member, handle.scopes.listWithRules()).record({ id: '', type: '', scopeId: null, path: null, folder, personalOwner: null, members: null, audience: pluginAudience(handle, pluginId), typeAudience: null })
  }

  function valuesOf(companyId: string, recordId: string): { version: number; fields: Record<string, LedgerValue> } {
    const s = companyData.forCompany(companyId).records.states([recordId])[0]
    let fields: Record<string, LedgerValue> = {}
    try { fields = s ? JSON.parse(s.fields) as Record<string, LedgerValue> : {} } catch { fields = {} }
    return { version: s?.version ?? 0, fields }
  }

  /**
   * `who` for a member (and kind) at a place, with the record's values (none
   * for a record not made yet); `role:<name>` is the plugin's role held on
   * that record (`at`, plan C3).
   */
  function mayRunAt(
    member: Member, actor: Pick<OperationActor, 'kind' | 'source'>, who: string[], values: Record<string, LedgerValue>, place: string,
    at: { pluginId: string; recordId: string | null },
  ): boolean {
    return mayRunAs(member, actor, who, values, place, at).may
  }

  /** `mayRunAt`, with the absent member they may run it only as the delegate of (null: in their own right). */
  function mayRunAs(
    member: Member, actor: Pick<OperationActor, 'kind' | 'source'>, who: string[], values: Record<string, LedgerValue>, place: string,
    at: { pluginId: string; recordId: string | null },
  ): { may: boolean; onBehalfOf: string | null } {
    const managesPlace = who.includes('dept_manager') && deps.managedFolders(member.companyId, member.userId).some(f => isSameOrAncestorPath(f, place))
    const holder = (role: string) => roleHolds?.(member.companyId, at.pluginId, at.recordId, role, member.userId) ?? null
    const asks = (holds: (role: string) => boolean) => mayAct(engineWho(who), member, { kind: actor.kind, source: actor.source }, values, managesPlace, holds, at.recordId !== null)
    if (asks(role => holder(role) === member.userId)) return { may: true, onBehalfOf: null }
    let absentee: string | null = null
    const may = asks(role => { absentee ??= holder(role); return holder(role) !== null })
    return { may, onBehalfOf: may ? absentee : null }
  }

  function mayRun(member: Member, actor: Pick<OperationActor, 'kind' | 'source'>, who: string[], recordId: string, place: string, pluginId: string): boolean {
    return mayRunAt(member, actor, who, valuesOf(member.companyId, recordId).fields, place, { pluginId, recordId })
  }

  /**
   * A record a create makes (of `object`'s type) is held to its type's `create_who` too (type-create.ts), as ACB's own
   * create holds it: when it is asked for, when it is approved and right before it is sent.
   */
  function createWhoHolds(member: Member, actor: Pick<OperationActor, 'kind' | 'source'>, plugin: ActivePlugin, object: string, place: string): boolean {
    return createWhoAs(member, actor, plugin, object, place).may
  }

  /** `createWhoHolds`, with the absent member they may only as the delegate of. */
  function createWhoAs(member: Member, actor: Pick<OperationActor, 'kind' | 'source'>, plugin: ActivePlugin, object: string, place: string): { may: boolean; onBehalfOf: string | null } {
    const createWho = plugin.types[plugin.manifest.objects[object]?.recordType ?? '']?.createWho
    return !createWho ? { may: true, onBehalfOf: null } : mayRunAs(member, actor, createWho, {}, place, { pluginId: plugin.pluginId, recordId: null })
  }

  /**
   * The checks right before a send (the connector repeats them after any
   * wait): the plugin still runs on the same connection, the records switch,
   * the member still belongs (and may still do it), the AI is not stopped,
   * the policy still allows it (`policyOk`), and they still see the record
   * — or would see the one this makes (`makesRecord`; `{ creates }`: a create of that outside object, whose type's
   * `create_who` holds too).
   */
  function precheckFor(
    member: Member, actor: Pick<OperationActor, 'kind' | 'source' | 'held'>, plugin: ActivePlugin, who: string[], recordId: string | null, place: string,
    policyOk: (now: ActivePlugin) => boolean, makesRecord: boolean | { creates: string } = false,
  ) {
    // The plugin as last read (the awaited part); everything else is read again synchronously by `now`, which the
    // connector asks once more right before the request leaves (plugin-connector.ts `Precheck`).
    let seen: ActivePlugin = plugin
    const now = (): string | null => {
      if (!companyData.forCompany(member.companyId).records.settings().enabled) return 'records-off'
      // The AI's token as it is now (revoked, fenced or stopped while the host was looked up → not sent).
      if (actorGone(actor)) return 'not-allowed'
      const role = deps.roleOf(member.companyId, member.userId)
      if (role === null) return 'not-member'
      if (actor.kind === 'ai' && aiStopCovers(deps.aiStops(member), 'plugin-operation')) return 'ai-stopped'
      const values = recordId ? valuesOf(member.companyId, recordId).fields : {}
      if (!mayRunAt({ ...member, role }, actor, who, values, place, { pluginId: plugin.pluginId, recordId })) return 'not-allowed'
      const asNow = { ...member, role }
      if (recordId !== null ? !readable(asNow, recordId) : makesRecord !== false && !newRecordReadable(asNow, plugin.pluginId, place)) return 'not-allowed'
      if (recordId === null && typeof makesRecord === 'object' && !createWhoHolds(asNow, actor, plugin, makesRecord.creates, place)) return 'not-allowed'
      // The installs read again (no await): the business plugin or its connector turned off or moved to another version,
      // or another mapping (field policies live in the packages and the mapping) since `seen` → not sent (Codex
      // follow-up round 1).
      // Compared with the plugin the request was prepared from (`plugin`), not only the last read: an upgrade, a new
      // key or a renewed connection in between is a change too (Codex follow-up rounds 2–3; `installsAsPrepared`).
      const installs = installsAsPrepared(companyData.forCompany(member.companyId).plugins, plugin)
      if (installs) return installs
      if (seen.fingerprint !== plugin.fingerprint || seen.keyId !== plugin.keyId) return 'policy-changed'
      if (!policyOk(seen)) return 'policy-changed'
      return null
    }
    return withNow(async (): Promise<string | null> => {
      const active = await plugins.active(member.companyId, plugin.pluginId)
      if (!active.ok) return active.problem
      if (active.plugin.connectionId !== plugin.connectionId) return 'connection-changed'
      seen = active.plugin
      return null
    }, now)
  }

  /**
   * The gate of a step's run (C4), checked before anything else so its one
   * answer tells nothing: an AI whose token is bound to a run of a business
   * plugin's step may call only that plugin's declared operations its step
   * allows, while the plugin runs. A core step's run (minutes reading): reads only. An
   * ordinary consultation: null.
   */
  async function stepRefusal(member: Member, actor: Pick<OperationActor, 'kind' | 'runId' | 'conversationId'>, pluginId: string, operation: string) {
    const run = actor.kind === 'ai' ? boundStepOf(companyData.forCompany(member.companyId), member.userId, actor) : null
    if (run && run !== 'missing' && !parsePluginRunStep(run.step)) {
      // A core step's run (minutes reading…) only reads a business plugin: what a まとまり gets from it
      // is the business plugin's own step (plugin-steps.md "After a meeting is read"; the core names none).
      const plugin = await plugins.active(member.companyId, pluginId)
      const op = plugin.ok && Object.prototype.hasOwnProperty.call(plugin.plugin.manifest.operations, operation) ? plugin.plugin.manifest.operations[operation] : undefined
      return op?.kind === 'read' ? null : notInStep()
    }
    const bound = await boundStep(member, actor, pluginId)
    if (bound === null) return null
    return bound && stepAllowsOperation(bound.step, bound.manifest, operation) ? null : notInStep()
  }

  /**
   * The same gate for a contract-3 call, narrower on purpose: the AI never reads with no
   * person present ("AI 単独では読めません"). An execution run is automatic whatever its step
   * (a core step's, a `start: ai_turn` step's; `start: person` steps have no run), so a token
   * bound to one is refused. What passes is a member's consultation, and a consultation of a
   * `start: person` step when the step allows the call (`stepAllowsCall`).
   */
  async function callStepRefusal(member: Member, actor: Pick<OperationActor, 'kind' | 'runId' | 'conversationId'>, pluginId: string, call: string) {
    if (actor.kind !== 'ai') return null
    if (actor.runId || inRun(member, actor.conversationId)) return notInStep()
    const bound = await boundStep(member, actor, pluginId)
    if (bound === null) return null
    return bound && stepAllowsCall(bound.step, bound.manifest, call) ? null : notInStep()
  }

  /**
   * The step a run-bound AI works in, for `pluginId`: null = not a business
   * plugin's step (a consultation, a core step); false = refused (another
   * plugin's, not running, the pinned version stopped).
   */
  async function boundStep(
    member: Member, actor: Pick<OperationActor, 'kind' | 'runId' | 'conversationId'>, pluginId: string,
  ): Promise<{ step: PluginStep; manifest: PluginManifest } | null | false> {
    if (actor.kind !== 'ai') return null
    const run = boundStepOf(companyData.forCompany(member.companyId), member.userId, actor)
    if (run === null) return null
    if (run === 'missing') return false
    const bound = parsePluginRunStep(run.step)
    if (!bound) return null
    if (bound.pluginId !== pluginId) return false
    const active = await plugins.active(member.companyId, pluginId)
    const installed = active.ok ? stepOf(active.plugin.manifest, bound.step) : null
    if (!active.ok || !installed) return false
    // The work's pinned version narrows the step (C5); its stop refuses everything.
    const step = runStepOf ? await runStepOf(member.companyId, run) : installed
    return step ? { step, manifest: active.plugin.manifest } : false
  }

  /**
   * The gate for an approval request (C4, per field): inside a step's run, a
   * write that needs a person's approval — a money field, any field or create
   * whose policy is `prior` — becomes a request only when the step declares
   * `approvals`; otherwise the gate's one answer (`NOT_IN_STEP`). A
   * consultation or a core step: null.
   */
  async function approvalStepRefusal(member: Member, actor: Pick<OperationActor, 'kind' | 'runId' | 'conversationId'>, pluginId: string) {
    const bound = await boundStep(member, actor, pluginId)
    if (bound === null) return null
    return bound && bound.step.tools.includes('approvals') ? null : notInStep()
  }

  /** The checks a record operation gets before its own work: (row, plugin, op, link) or the refusal. */
  async function recordChecks(member: Member, actor: OperationActor, pluginId: string, recordId: string, operation: string) {
    const gate = await stepRefusal(member, actor, pluginId, operation)
    if (gate) return { refusal: gate } as const
    if (!companyData.forCompany(member.companyId).records.settings().enabled) return { refusal: refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code }) } as const
    const row = readable(member, recordId)
    if (!row) return { refusal: notFound() } as const
    const active = await plugins.active(member.companyId, pluginId)
    if (!active.ok) return { refusal: notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId)) } as const
    if (actor.kind === 'ai' && aiStopCovers(deps.aiStops(member), 'plugin-operation')) return { refusal: refuse('forbidden', AI_STOPPED_WORDS, { code: 'ACB_STOPPED' }) } as const
    const plugin = active.plugin
    const op = Object.prototype.hasOwnProperty.call(plugin.manifest.operations, operation) ? plugin.manifest.operations[operation] : undefined
    if (!op) return { refusal: refuse('not-found', 'この操作はありません', { code: 'OPERATION_NOT_FOUND' }) } as const
    if (!reaches(op, callOf(actor))) return { refusal: notVia() } as const
    if (op.kind === 'create' && op.createsRecord) return { refusal: refuse('bad-request', 'この操作は記録を新しく作るものです（記録を指定しません）', { code: 'OPERATION_CREATES_RECORD' }) } as const
    const link = companyData.forCompany(member.companyId).plugins.linkOfRecord(recordId)
    if (!link || link.pluginId !== pluginId || link.connectionId !== plugin.connectionId || link.object !== (op.attachTo ?? op.object)) {
      return { refusal: conflict('この記録は、いまの接続から取り込んだものではありません', 'NOT_LINKED') } as const
    }
    const place = placeOf(row)
    const runs = mayRunAs(member, actor, op.who, valuesOf(member.companyId, recordId).fields, place, { pluginId, recordId })
    if (!runs.may) {
      return { refusal: refuse('forbidden', actor.kind === 'ai' && !op.who.includes('ai') ? 'この操作は AI からはできません' : 'この操作をする権限がありません', { code: 'NOT_ALLOWED' }) } as const
    }
    return { refusal: null, row, plugin, op, link, place, standsInFor: runs.onBehalfOf === null ? [] : [runs.onBehalfOf] } as const
  }

  /** The checks a create of a record gets (no record yet): the folder it would go to stands for the record. */
  async function newRecordChecks(member: Member, actor: OperationActor, pluginId: string, operation: string) {
    const gate = await stepRefusal(member, actor, pluginId, operation)
    if (gate) return { refusal: gate } as const
    if (!companyData.forCompany(member.companyId).records.settings().enabled) return { refusal: refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code }) } as const
    const active = await plugins.active(member.companyId, pluginId)
    if (!active.ok) return { refusal: notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId)) } as const
    if (actor.kind === 'ai' && aiStopCovers(deps.aiStops(member), 'plugin-operation')) return { refusal: refuse('forbidden', AI_STOPPED_WORDS, { code: 'ACB_STOPPED' }) } as const
    const plugin = active.plugin
    const op = Object.prototype.hasOwnProperty.call(plugin.manifest.operations, operation) ? plugin.manifest.operations[operation] : undefined
    if (!op || op.kind !== 'create' || !op.createsRecord) return { refusal: refuse('not-found', 'この操作はありません', { code: 'OPERATION_NOT_FOUND' }) } as const
    if (!reaches(op, callOf(actor))) return { refusal: notVia() } as const
    const place = plugin.mapping.objects[op.object]?.visibleToFolder ?? ''
    const runs = mayRunAs(member, actor, op.who, {}, place, { pluginId, recordId: null })
    if (!newRecordReadable(member, pluginId, place) || !runs.may) {
      return { refusal: refuse('forbidden', actor.kind === 'ai' && !op.who.includes('ai') ? 'この操作は AI からはできません' : 'この操作をする権限がありません', { code: 'NOT_ALLOWED' }) } as const
    }
    const creates = createWhoAs(member, actor, plugin, op.object, place)
    if (!creates.may) {
      return { refusal: refuse('forbidden', actor.kind === 'ai' ? CREATE_NOT_ALLOWED.ai : CREATE_NOT_ALLOWED.person, { code: CREATE_NOT_ALLOWED.code }) } as const
    }
    return { refusal: null, plugin, op, place, standsInFor: [...new Set([runs.onBehalfOf, creates.onBehalfOf])].filter(id => id !== null) } as const
  }

  /**
   * An operation the member may see: of a record they may read; a create of a
   * record not made yet — only its actor and owners / admins.
   */
  async function opFor(member: Member, pluginId: string, operationId: string) {
    const op = typeof operationId === 'string' && operationId.length <= 100 ? companyData.forCompany(member.companyId).plugins.operation(operationId) : null
    if (!op || op.pluginId !== pluginId) return null
    if (op.recordId === null) return op.actorId === member.userId || FULL_ACCESS_ROLES.has(member.role) ? op : null
    return readable(member, op.recordId) ? op : null
  }

  /**
   * What an operation would leave in the record it is about (`recordId` null: one it would make), against the rules of
   * the record's type: asked before anything is sent, since a refusal after it would leave the outside changed. Judged
   * twice, and both must hold: the record as the write leaves it (the fields asked), and the record once what the outside
   * then holds is read back (every field read from the properties written; one ACB cannot read counts as empty).
   */
  function unmetRules(companyId: string, plugin: ActivePlugin, w: OperationWrite): Refusal | null {
    const type = plugin.manifest.objects[w.object]?.recordType
    if (!type) return null
    const [asked, readBack] = writeViews({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, w.object, w.asked, w.written)
    // Who must say OK, by the label the plugin gives the role; and the writer's own OK, by the engine's one rule.
    const roleLabel = (role: string) => (Object.prototype.hasOwnProperty.call(plugin.manifest.roles, role) ? plugin.manifest.roles[role].label : null)
    const writerOks = w.okAtApproval ? () => true : undefined
    const author = w.okAtApproval || w.author === undefined ? undefined : {
      ...w.author, managedFolders: deps.managedFolders,
      holdsOnRecord: (c: string, _type: string, recordId: string, role: string, userId: string) => roleHolds?.(c, plugin.pluginId, recordId, role, userId) === userId,
      holdsInCompany: (c: string, _type: string, role: string, userId: string) => roleHolds?.(c, plugin.pluginId, null, role, userId) === userId,
    }
    const judge = (fields: Record<string, AcbValue>) => deps.writer.unmetRules(companyId, {
      type, recordId: w.recordId, fields: fields as Record<string, LedgerValue>, by: w.by, gives: w.gives ?? (() => false), roleLabel, writerOks, author,
    })
    return judge(asked) ?? judge(readBack)
  }

  /**
   * Who writes, for the field policies (design 「確かめて1回押す」 §6): an AI with nobody there — its token bound to a run
   * (`runId`), or a consultation whose conversation is a live run's (the same server-side judgement as the step gate's,
   * `callStepRefusal`). A person, and the AI of a person's consultation, are there. `ai`: the actor the route made from the
   * token, never the body — a person's approval is what writes an `ai_prior` field an AI asked for.
   */
  function writeWhen(member: Member, actor: Pick<OperationActor, 'kind' | 'runId' | 'conversationId'>): WriteWhen {
    return { ai: actor.kind === 'ai', unattended: actor.kind === 'ai' && (!!actor.runId || inRun(member, actor.conversationId)) }
  }

  return { writeWhen, readable, basisOf, newRecordReadable, valuesOf, unmetRules, mayRunAt, mayRun, createWhoHolds, precheckFor, stepRefusal, callStepRefusal, approvalStepRefusal, recordChecks, newRecordChecks, opFor, useRoles, usePinnedSteps }
}

export type OperationChecks = ReturnType<typeof createOperationChecks>
